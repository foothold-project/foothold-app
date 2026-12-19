"""가스 측정 노드의 가상 값 (상위 · 실제 센서 없음, 임무 설계 3 차 12/02).

설계 hazard_v3 (map-missions-1202/design/src3) 와 같은 표 · 규칙:
  장소별 보통 범위 (잡음도 범위 안에서 자름) · 1 Hz · 판정은 창의 30 초 뒤 평균.
  위험선 = 산업안전보건기준 규칙 제618조 적정공기 (산소 18 % 이상 23.5 % 미만 · 탄산가스 1.5 % 미만 ·
  일산화탄소 30 ppm 미만 · 황화수소 10 ppm 미만). 가연성 10 / 20 % LEL 은 조문 값이 아닌 검지기 통상 설정 (가정).
  경보 사례는 노드마다 alert_rate 확률로 생기고 20 초부터 시정수 13 초로 오른다 (센서 응답 약 30 초).
값은 씨앗 (run · 지점 · 단계) 으로 정해져 다시 돌려도 같다.
"""
import math
import random

GASES = (  # key, unit, noise, resolution, warn, danger, danger2
    ('O2', '%', .05, .1, ('<', 19.5), ('<', 18.0), ('>=', 23.5)),
    ('CO2', '%', .005, .01, ('>=', 1.0), ('>=', 1.5), None),
    ('H2S', 'ppm', .2, .1, ('>=', 5), ('>=', 10), None),
    ('CO', 'ppm', .5, 1, ('>=', 25), ('>=', 30), None),
    ('LEL', '% LEL', .3, 1, ('>=', 10), ('>=', 20), None),
)
BANDS = {
    'normal': dict(O2=(20.6, 20.9), CO2=(.03, .08), H2S=(0, 1.), CO=(0, 5), LEL=(0, 2)),
    'wastewater': dict(O2=(20.5, 20.9), CO2=(.04, .15), H2S=(1., 3.), CO=(0, 5), LEL=(0, 2)),
    'loading': dict(O2=(20.6, 20.9), CO2=(.03, .08), H2S=(0, 1.), CO=(0, 5), LEL=(1, 3)),
    'underground': dict(O2=(20.3, 20.8), CO2=(.05, .30), H2S=(.2, 1.5), CO=(0, 5), LEL=(0, 2)),
}
EXCURSION = dict(H2S=(2, 14), CO=(10, 40), LEL=(5, 28), CO2=(.5, 2.2), O2=(-3.5, -.8))
AVG_FROM = 30


def _over(value, rule):
    op, x = rule
    return value < x if op == '<' else value >= x


class GasSource:
    """한 노드의 가상 센서. sample(i) 는 i 초째 다섯 값 (dict). 다시 재기 창은 같은 경보 사례가 이어진다."""

    def __init__(self, seed, spot, alert_rate):
        rng = random.Random(seed)
        band = BANDS[spot]
        self.spot, self.band, self.rng = spot, band, rng
        self.base = {k: rng.uniform(lo + (hi - lo) * .15, hi - (hi - lo) * .15) for k, (lo, hi) in band.items()}
        self.excursion = None
        if rng.random() < alert_rate:
            key = rng.choice(list(EXCURSION))
            lo, hi = EXCURSION[key]
            self.excursion = (key, rng.uniform(lo, hi))

    def sample(self, second):
        out = {}
        for key, _unit, noise, res, *_ in GASES:
            lo, hi = self.band[key]
            value = min(hi, max(lo, self.base[key] + self.rng.gauss(0, noise)))
            if self.excursion and self.excursion[0] == key and second >= 20:
                value += self.excursion[1] * (1 - math.exp(-(second - 20) / 13))
            value = max(0., value)
            out[key] = round(round(value / res) * res, 2)
        return out


def judge(window):
    """window = [sample dict, ...] (1 Hz). 30 초 뒤 평균으로 -> (level, trigger, averages)."""
    tail = window[AVG_FROM:] or window
    avg = {key: sum(s[key] for s in tail) / len(tail) for key, *_ in GASES}
    level, trigger = 'NORMAL', None
    for key, _unit, _n, _r, warn, danger, danger2 in GASES:
        if _over(avg[key], danger) or (danger2 and _over(avg[key], danger2)):
            return 'DANGER', key, avg
        if level == 'NORMAL' and _over(avg[key], warn):
            level, trigger = 'WARN', key
    return level, trigger, avg


SERIES_POINTS = 20   # contracts GAS_SERIES_POINTS: 기록은 묶음 평균으로 (실행기 링크 한 프레임 4 KB 안)


def reading(spot, window_s, first_level, level, trigger, avg, window, remeasured):
    """contracts GasReading. 판정 · lo · hi 는 1 Hz 전체, samples 는 sample_s 초 묶음 평균 (최대 SERIES_POINTS 점)."""
    step = max(1, math.ceil(len(window) / SERIES_POINTS))
    channels = []
    for key, unit, *_ in GASES:
        xs = [s[key] for s in window]
        blocks = [xs[i:i + step] for i in range(0, len(xs), step)]
        channels.append(dict(gas=key, unit=unit, avg=round(float(avg[key]), 3), lo=float(min(xs)), hi=float(max(xs)),
                             samples=[round(sum(b) / len(b), 3) for b in blocks]))
    return dict(virtual=True, spot=spot, level=level, first_level=first_level, trigger=trigger,
                remeasured=remeasured, hz=1, window_s=window_s, sample_s=step, channels=channels)


SPOT_TEXT = {'normal': '', 'wastewater': '폐수 ', 'loading': '적재구 ', 'underground': '지하 '}
GAS_TEXT = {'O2': '산소', 'CO2': '탄산가스', 'H2S': '황화수소', 'CO': '일산화탄소', 'LEL': '가연성'}
UNIT = {key: unit for key, unit, *_ in GASES}


def alert_reason(spot, level, trigger, avg, remeasure):
    text = f"{SPOT_TEXT[spot]}{GAS_TEXT[trigger]} 30 초 평균 {avg[trigger]:.1f} {UNIT[trigger]} {'위험' if level == 'DANGER' else '주의'}"
    return text + (' · 다시 잼' if remeasure else '')
