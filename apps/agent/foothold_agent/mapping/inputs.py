"""Shared read-only DDS subscribers on an already initialized NIC/participant."""
import threading
from collections import deque

LOW_TOPIC = 'rt/lowstate'
SPORT_TOPIC = 'rt/sportmodestate'
RAW_TOPIC = 'rt/utlidar/cloud'
DEFAULT_TOPIC = 'rt/utlidar/cloud_deskewed'
ODOM_TOPIC = 'rt/utlidar/robot_odom'

# reopen 으로 물러나 닫기를 기다리는 DDS 읽기는 토픽마다 이 개수까지 (닫기가 막혀도 다시 열 수 있게, 쌓이지는 않게)
CLOSE_PENDING_MAX = 3

CLOUD = 'rt/uslam/frontend/cloud_world_ds'
MAP = 'rt/uslam/cloud_map'
FRONTEND = 'rt/uslam/frontend/odom'
LOCALIZATION = 'rt/uslam/localization/odom'


class Handle:
    def __init__(self, bus, topic, callback):
        self.bus, self.topic, self.callback = bus, topic, callback

    def Close(self):
        self.bus.remove(self.topic, self.callback)


class CloudBus:
    def __init__(self):
        self.lock = threading.RLock()
        self.topics = {}
        self.types = {}
        self.closing = {}  # topic -> 옛 읽기를 닫는 스레드 (reopen)
        self.reopening = set()  # 새 읽기를 여는 중인 토픽
        self.to_close = {}  # topic -> 닫기를 기다리는 물러난 읽기
        self.closing_now = set()  # 지금 Close() 중인 토픽 (막혀 있을 수 있음)

    def subscribe(self, topic, callback, *, odometry=False, pose_type=None):
        kind=pose_type or ('Odometry' if odometry else 'PointCloud2')
        if kind=='PoseStamped':
            from unitree_sdk2py.idl.geometry_msgs.msg.dds_ import PoseStamped_ as Message
        elif kind=='Odometry':
            from unitree_sdk2py.idl.nav_msgs.msg.dds_ import Odometry_ as Message
        elif kind=='PointCloud2':
            from unitree_sdk2py.idl.sensor_msgs.msg.dds_ import PointCloud2_ as Message
        else:
            raise ValueError('unsupported observation type')
        with self.lock:
            if topic in self.types and self.types[topic]!=kind:
                raise ValueError('conflicting observation types')
            if topic not in self.topics:
                callbacks = set()
                sub = self.reader(topic, Message, callbacks)
                self.topics[topic] = sub, callbacks
                self.types[topic] = kind
            self.topics[topic][1].add(callback)
        return Handle(self, topic, callback)

    def reader(self, topic, message_type, callbacks):
        from unitree_sdk2py.core.channel import ChannelSubscriber
        sub = ChannelSubscriber(topic, message_type)
        sub.message_type = message_type
        def dispatch(message):
            with self.lock:
                entry = self.topics.get(topic)
                if entry is not None and entry[0] is not sub:
                    return  # reopen 으로 물러난 읽기: 새 읽기와 겹쳐 같은 판을 두 번 주지 않는다
                listeners = tuple(callbacks)
            for listener in listeners:
                try:
                    listener(message)
                except Exception:
                    pass  # one observation cannot break another or safety
        try:
            sub.Init(dispatch, 0)
        except BaseException:
            sub.Close()
            raise
        return sub

    def reopen(self, topic):
        """조용히 멎은 DDS 읽기 하나를 새로 연다 (같은 콜백들). 새 읽기의 Init 은 잠금 밖에서 (막혀도 다른 토픽 콜백을 붙잡지 않게),
        같은 토픽의 동시 reopen 은 하나만. 물러난 읽기는 토픽마다 하나인 닫기 스레드가 차례로 닫는다. 앞 닫기가 막혀도 다시 열 수
        있지만, 닫기를 기다리는 읽기가 CLOSE_PENDING_MAX 개면 더 열지 않는다 (DDS 읽기 · 스레드 상한)."""
        with self.lock:
            entry = self.topics.get(topic)
            pending = len(self.to_close.get(topic, ())) + (topic in self.closing_now)
            if not entry or topic in self.reopening or pending >= CLOSE_PENDING_MAX:
                return False
            self.reopening.add(topic)  # 잠금 밖 Init 동안 같은 토픽의 다른 reopen 을 막는다
            old, callbacks = entry
        try:
            new = self.reader(topic, old.message_type, callbacks)
        except BaseException:
            with self.lock:
                self.reopening.discard(topic)
            raise
        with self.lock:
            self.reopening.discard(topic)
            if self.topics.get(topic) is not entry:
                stale, new = new, None  # 그 사이 구독이 모두 닫혔거나 바뀜
            else:
                self.topics[topic] = new, callbacks
                stale = old
            self.to_close.setdefault(topic, deque()).append(stale)
            closer = self.closing.get(topic)
            if closer is None or not closer.is_alive():
                closer = threading.Thread(target=self.drain, args=(topic,), daemon=True, name='cloud-bus-close')
                self.closing[topic] = closer
                closer.start()  # 잠금 안에서 시작해 예약이 비는 틈이 없다
        return new is not None

    def blocked(self, topic):
        """이 토픽을 더 열 수 없는가: 닫기 대기 읽기가 모두 막혀 있고, 지금 교체 중도 아님 (교체 중의 거절은 막힘이 아니다)."""
        with self.lock:
            pending = len(self.to_close.get(topic, ())) + (topic in self.closing_now)
            return topic in self.topics and topic not in self.reopening and pending >= CLOSE_PENDING_MAX

    def drain(self, topic):
        while True:
            with self.lock:
                queue = self.to_close.get(topic)
                if not queue:
                    self.closing_now.discard(topic)
                    self.closing.pop(topic, None)
                    return
                stale = queue.popleft()
                self.closing_now.add(topic)
            try:
                stale.Close()
            except Exception:
                pass

    def remove(self, topic, callback):
        sub = None
        with self.lock:
            entry = self.topics.get(topic)
            if entry:
                entry[1].discard(callback)
                if not entry[1]:
                    sub, _ = self.topics.pop(topic)
                    self.types.pop(topic, None)
        if sub:
            sub.Close()

    def close(self):
        with self.lock:
            entries, self.topics = self.topics, {}
            self.types = {}
        for sub, _ in entries.values():
            try:
                sub.Close()
            except Exception:
                pass


class ObservationInputs:
    """No new participant; callbacks never touch a motion interface."""
    def init_observations(self):
        self.cloud_bus = CloudBus()
        self.sport_listeners = ()

    def cloud(self, topic, callback):
        return self.cloud_bus.subscribe(topic, callback)

    def odometry(self, callback):
        return self.cloud_bus.subscribe(ODOM_TOPIC, callback, odometry=True)

    def add_sport_listener(self, callback):
        self.sport_listeners = (*self.sport_listeners, callback)

    def remove_sport_listener(self, callback):
        self.sport_listeners = tuple(c for c in self.sport_listeners if c != callback)

    def add_low_listener(self, callback):
        self.low_listeners = (*getattr(self, 'low_listeners', ()), callback)

    def remove_low_listener(self, callback):
        self.low_listeners = tuple(c for c in getattr(self, 'low_listeners', ()) if c != callback)

    def low(self, primary, message):
        primary(message)  # safety feedback first, as sport()
        for callback in getattr(self, 'low_listeners', ()):
            try:
                callback(message)
            except Exception:
                pass

    def sport(self, primary, message):
        primary(message)  # preserve original safety feedback first
        for callback in self.sport_listeners:
            try:
                callback(message)
            except Exception:
                pass
