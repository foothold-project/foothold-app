"""순정 · 저수준 라이다 화면 판 비교: rosbag2 (sqlite) 기록을 실제 media.Source 에 흘려 넣는다.

기록에 /utlidar/cloud · /utlidar/cloud_deskewed · /utlidar/robot_odom 이 있어야 한다
(예: go2x_raw/20261119-0520-room-walk-full/bag/bag_0.db3, 순정 걷기).
  순정  : deskewed + raw + odom 을 그대로 넣는다 (지금 실기 순정과 같음).
  저수준: --switch 초까지 순정, 그 뒤 deskewed · odom 을 끊고 raw + 몸 IMU 만 넣는다.
          기록에 rt/lowstate 가 없어 몸 IMU 는 robot_odom 의 자세 (w x y z) 로 대신한다 (자리는 버린다).
출력: 모드별 화면 판 주기 · 점 수 · 전환 때 가장 긴 빈틈, 저수준 판이 같은 때 순정 판 점과 얼마나 겹치는지.
의존성: numpy (에이전트 slam extra 와 같음). 쓰기 없음.

  PYTHONPATH=apps/agent python apps/agent/tools/lidar_lowlevel_replay.py BAG.db3 --seconds 120 --switch 20
"""
import argparse
import sqlite3
import statistics
import struct
from types import SimpleNamespace as NS


class Reader:
    def __init__(self, data):
        self.data, self.at = data, 4

    def align(self, n):
        self.at += -(self.at-4) % n

    def u32(self):
        self.align(4)
        value = struct.unpack_from('<I', self.data, self.at)[0]
        self.at += 4
        return value

    def i32(self):
        self.align(4)
        value = struct.unpack_from('<i', self.data, self.at)[0]
        self.at += 4
        return value

    def u8(self):
        value = self.data[self.at]
        self.at += 1
        return value

    def f64(self):
        self.align(8)
        value = struct.unpack_from('<d', self.data, self.at)[0]
        self.at += 8
        return value

    def text(self):
        n = self.u32()
        value = self.data[self.at:self.at+n-1].decode()
        self.at += n
        return value

    def header(self):
        sec, nanosec = self.i32(), self.u32()
        return NS(stamp=NS(sec=sec, nanosec=nanosec), frame_id=self.text())


def cloud(data):
    r = Reader(data)
    header = r.header()
    height, width = r.u32(), r.u32()
    fields = []
    for _ in range(r.u32()):
        name, offset, datatype = r.text(), r.u32(), r.u8()
        fields.append(NS(name=name, offset=offset, datatype=datatype, count=r.u32()))
    big = bool(r.u8())
    point_step, row_step, size = r.u32(), r.u32(), r.u32()
    body = data[r.at:r.at+size]
    return NS(header=header, height=height, width=width, fields=fields, is_bigendian=big,
              point_step=point_step, row_step=row_step, data=body)


def odom(data):
    r = Reader(data)
    header = r.header()
    r.text()  # child frame
    p = [r.f64() for _ in range(3)]
    x, y, z, w = (r.f64() for _ in range(4))
    return NS(header=header, pose=NS(pose=NS(position=NS(x=p[0], y=p[1], z=p[2]),
                                             orientation=NS(w=w, x=x, y=y, z=z))))


TOPICS = ('/utlidar/cloud', '/utlidar/cloud_deskewed', '/utlidar/robot_odom')


def messages(path, seconds):
    db = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    ids = {name: i for i, name in db.execute('select id, name from topics') if name in TOPICS}
    if set(ids) != set(TOPICS):
        raise SystemExit(f'bag needs {TOPICS}, has {sorted(ids)}')
    names = {i: name for name, i in ids.items()}
    first = None
    query = f'select topic_id, timestamp, data from messages where topic_id in ({",".join("?"*len(ids))}) order by timestamp'
    for topic, stamp, data in db.execute(query, tuple(ids.values())):
        first = stamp if first is None else first
        at = (stamp-first)/1e9
        if at > seconds:
            return
        yield names[topic], at, bytes(data)


# media.R_BASE_LIDAR · T_BASE_LIDAR · BODY_BOX 와 같은 값 (고치기 전 판과 비교하려고 여기 둔다).
R_BASE_LIDAR = ((0.5261139869689941, -0.8101357817649841, 0.2586197257041931),
                (-0.838668167591095, -0.5446428060531616, 1.5481723494303878e-06),
                (0.1408541053533554, -0.2168969362974167, -0.9659792184829712))
T_BASE_LIDAR = (0.28215980529785156, 1.0244548320770264e-07, -2.9802322387695312e-08)
BODY_BOX = ((-.5, .5), (-.22, .22), (-.25, .2))


def useful(xyz, frame):
    """화면에 쓸모 있는 점 수: (0,0,0) 채움 점을 빼고, 센서 좌표 판이면 몸 상자 안 점도 뺀다."""
    import numpy as np
    keep = np.abs(xyz).sum(1) > 0
    if frame in ('lidar_link', 'utlidar_lidar'):
        base = xyz.astype('<f8') @ np.array(R_BASE_LIDAR).T + np.array(T_BASE_LIDAR)
        (x0, x1), (y0, y1), (z0, z1) = BODY_BOX
        keep &= ~((base[:, 0] > x0) & (base[:, 0] < x1) & (base[:, 1] > y0) & (base[:, 1] < y1)
                  & (base[:, 2] > z0) & (base[:, 2] < z1))
    return int(keep.sum())


LIO_YAW, LIO_SHIFT = .7, (3., -2., .1)   # 흉내 Point-LIO 틀이 순정 odom 틀과 다른 만큼 (맞춤 시험)


def fake_lio(message):
    """robot_odom (base) 을 다른 틀의 Point-LIO 몸 (L2 IMU) 자세로 바꾼 Odometry 흉내."""
    import math
    from foothold_agent.mapping.poses import BASE_IN_LIO_BODY
    p, q = message.pose.pose.position, message.pose.pose.orientation
    w, x, y, z = q.w, q.x, q.y, q.z
    r = ((1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y)), (2*(x*y+w*z), 1-2*(x*x+z*z), 2*(y*z-w*x)),
         (2*(x*z-w*y), 2*(y*z+w*x), 1-2*(x*x+y*y)))
    body = [(p.x, p.y, p.z)[i] - sum(r[i][k]*BASE_IN_LIO_BODY[k] for k in range(3)) for i in range(3)]
    c, s = math.cos(LIO_YAW), math.sin(LIO_YAW)
    moved = (c*body[0]-s*body[1]+LIO_SHIFT[0], s*body[0]+c*body[1]+LIO_SHIFT[1], body[2]+LIO_SHIFT[2])
    h = (math.cos(LIO_YAW/2), 0., 0., math.sin(LIO_YAW/2))
    q2 = (h[0]*w-h[3]*z, h[0]*x-h[3]*y, h[0]*y+h[3]*x, h[0]*z+h[3]*w)
    return NS(header=NS(frame_id='pointlio_odom', stamp=message.header.stamp),
              pose=NS(pose=NS(position=NS(x=moved[0], y=moved[1], z=moved[2]),
                              orientation=NS(w=q2[0], x=q2[1], y=q2[2], z=q2[3]))))


def run(path, seconds, switch, lio=False, cut=True):
    import numpy as np
    from foothold_agent.go2_direct import media
    clock = NS(t=0.)
    source = media.Source(NS(robot='replay', approval=NS(robot_serial='replay')), {}, object(),
                          now=lambda: clock.t, include_depth=False, recorder=NS(lidar=lambda raw: None))
    sent, truth = [], []
    original = source.publish

    def publish(channel, received, frame):
        header, payload = frame
        xyz = np.frombuffer(payload, '<f4').reshape(-1, 3)
        sent.append((clock.t, header['frame'], header['count'], useful(xyz, header['frame']),
                     xyz if switch is not None and clock.t > switch else None))
        original(channel, received, frame)
    source.publish = publish
    next_poll = 0.
    for topic, at, data in messages(path, seconds):
        while next_poll <= at:  # the lidar worker polls every 0.02 s
            clock.t = next_poll
            source.publish_clouds()
            next_poll += .02
        clock.t = at
        low = cut and switch is not None and at >= switch
        if topic == '/utlidar/cloud':
            source.cloud(cloud(data))
        elif topic == '/utlidar/cloud_deskewed':
            message = cloud(data)
            if low:
                xyz = np.frombuffer(message.data, '<f4').reshape(-1, message.point_step//4)[:, :3]
                truth.append((at, xyz[np.abs(xyz).sum(1) > 0]))
            else:
                source.deskewed(message)
        else:
            message = odom(data)
            q = message.pose.pose.orientation
            if hasattr(source.poses, 'low'):  # 고치기 전 판에는 몸 IMU 길이 없다
                source.poses.low(NS(imu_state=NS(quaternion=[q.w, q.x, q.y, q.z])))
            if not low:
                source.poses.odom(message)
            if lio:
                source.poses.point_lio(fake_lio(message), 'pointlio_odom')
    return sent, truth


def summary(sent, start, end):
    rows = [s for s in sent if start <= s[0] < end]
    if len(rows) < 2:
        return None
    gaps = [b[0]-a[0] for a, b in zip(rows, rows[1:])]
    return dict(frames=len(rows), hz=round((len(rows)-1)/(rows[-1][0]-rows[0][0]), 2),
                count_median=statistics.median(r[2] for r in rows), count_min=min(r[2] for r in rows),
                useful_median=statistics.median(r[3] for r in rows),
                frame=sorted({r[1] for r in rows}), max_gap_s=round(max(gaps), 3))


def overlap(sent, truth, switch):
    """저수준 판마다, 같은 때 (0.05 s 안) 순정 deskewed 실점 가운데 5 cm 안에 저수준 점이 있는 몫 (가까울수록 같은 모습)."""
    import numpy as np
    shares = []
    for at, _, _, _, xyz in sent:
        if xyz is None or at < switch+1:
            continue
        near = [t for t in truth if abs(t[0]-at) <= .05]
        if not near or not len(xyz):
            continue
        ref = near[0][1][::4]
        d = np.sqrt(((ref[:, None, :]-xyz[None, ::2, :])**2).sum(-1)).min(1)
        shares.append(float((d < .05).mean()))
        if len(shares) >= 40:
            break
    return round(statistics.median(shares), 3) if shares else None


def cells(sent, start):
    """웹 lidaracc.ts 처럼 odom 판 점을 10 cm 칸으로 쌓은 칸 모음 ((0,0,0) 채움 점은 뺌)."""
    import numpy as np
    keys = set()
    for at, frame, _, _, xyz in sent:
        if xyz is None or at < start or frame != 'odom':
            continue
        xyz = xyz[np.abs(xyz).sum(1) > 0]
        keys.update(map(tuple, np.floor(xyz / .1).astype(int).tolist()))
    return keys


def agreement(low, factory):
    """쌓은 저수준 칸 가운데 순정이 같은 때 쌓은 칸 (이웃 1 칸 포함) 에 드는 몫."""
    if not low:
        return None
    near = {(x+a, y+b, z+c) for x, y, z in factory for a in (-1, 0, 1) for b in (-1, 0, 1) for c in (-1, 0, 1)}
    return round(sum(k in near for k in low) / len(low), 3)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('bag')
    parser.add_argument('--seconds', type=float, default=120)
    parser.add_argument('--switch', type=float, default=20)
    parser.add_argument('--lio', action='store_true', help='Point-LIO 자세 흉내 (robot_odom 을 다른 틀로 옮김) 도 넣는다')
    args = parser.parse_args()
    factory, _ = run(args.bag, args.seconds, args.switch, cut=False)
    low, truth = run(args.bag, args.seconds, args.switch, lio=args.lio)
    print('factory', summary(factory, 1, args.seconds))
    print('low before switch', summary(low, 1, args.switch))
    print('low after switch', summary(low, args.switch+1, args.seconds))
    print('switch window (-1 .. +5 s)', summary(low, args.switch-1, args.switch+5))
    print('low overlap with factory deskewed (5 cm)', overlap(low, truth, args.switch))
    a, b = cells(low, args.switch+1), cells(factory, args.switch+1)
    print('accumulated 10 cm cells: low', len(a), 'factory', len(b), 'low cells inside factory cells (±1)', agreement(a, b))
    late = [s for s in low if s[0] > args.switch]
    print('first frame after switch', late[0][:4] if late else None)


if __name__ == '__main__':
    main()
