"""현장 Wi-Fi 이름 (SSID) 읽기 · 보기 전용 (B2.3 로봇 설정 「현장 Wi-Fi」).

Jetson (Ubuntu · NetworkManager) 에서 지금 붙은 망 이름을 읽어 hello 와 상태 metrics.ssid 로 보낸다.
Core · 조종권 · STOP 어느 것도 읽지 않는다. 읽는 차례:
  1. nmcli -t -f ACTIVE,SSID dev wifi list --rescan no   (NetworkManager · 새로 훑지 않고 지금 목록만)
  2. iwgetid -r                                          (wireless-tools)
둘 다 없거나 (유선 · 도구 없음) 읽지 못하면 None. 지어내지 않는다.
상태 고리를 막지 않게 읽기는 뒤쪽 스레드가 REFRESH_S 마다 하고, 부르는 쪽은 마지막 값만 받는다.
"""
import shutil
import subprocess
import threading
import unicodedata

REFRESH_S = 10.0
TIMEOUT_S = 2.0


def valid(ssid):
    """SSID 1~32 바이트 · 제어 글자 없음 (서버 계약 DisplaySsid 와 같은 규칙). 아니면 None."""
    if type(ssid) is not str:
        return None
    try:
        size = len(ssid.encode('utf-8'))
    except UnicodeEncodeError:
        return None
    if not 1 <= size <= 32 or any(unicodedata.category(c) == 'Cc' for c in ssid):
        return None
    return ssid


def _unescape_terse(value):
    """nmcli -t 는 값 안의 ':' 와 '\\' 를 '\\:' · '\\\\' 로 적는다."""
    out, i = [], 0
    while i < len(value):
        if value[i] == '\\' and i + 1 < len(value):
            out.append(value[i + 1])
            i += 2
        else:
            out.append(value[i])
            i += 1
    return ''.join(out)


def from_nmcli(text):
    """`nmcli -t -f ACTIVE,SSID dev wifi list` 출력에서 붙은 망 (ACTIVE=yes) 이름."""
    for line in text.splitlines():
        active, sep, rest = line.partition(':')
        if sep and active == 'yes':
            ssid = valid(_unescape_terse(rest))
            if ssid:
                return ssid
    return None


def from_iwgetid(text):
    return valid(text.rstrip('\n'))


READERS = (
    (('nmcli', '-t', '-f', 'ACTIVE,SSID', 'dev', 'wifi', 'list', '--rescan', 'no'), from_nmcli),
    (('iwgetid', '-r'), from_iwgetid),
)


def read_ssid(run=subprocess.run, which=shutil.which):
    """지금 붙은 Wi-Fi 이름 · 모르면 None (도구 없음 · 시간 넘김 · 실패 모두 None)."""
    for argv, parse in READERS:
        if which(argv[0]) is None:
            continue
        try:
            done = run(list(argv), capture_output=True, text=True, timeout=TIMEOUT_S, check=False)
        except (OSError, subprocess.SubprocessError):
            continue
        if done.returncode == 0:
            ssid = parse(done.stdout or '')
            if ssid:
                return ssid
    return None


class SsidReader:
    """부르면 마지막으로 읽은 SSID (막지 않음). start() 뒤 뒤쪽 스레드가 REFRESH_S 마다 다시 읽는다."""

    def __init__(self, read=None, every=REFRESH_S):
        self.read = read if read is not None else read_ssid   # 모듈 이름으로 찾음: 시험 (conftest) 이 기계 Wi-Fi 를 읽지 않게 바꿀 수 있다
        self.every = every
        self.value = None
        self._stop = threading.Event()
        self._thread = None

    def __call__(self):
        return self.value

    def refresh(self):
        try:
            self.value = valid(self.read())
        except Exception:   # 보기 전용: 읽기 실패가 에이전트를 멈추게 하지 않는다
            self.value = None
        return self.value

    def start(self):
        if self._thread is None:
            self._thread = threading.Thread(target=self._loop, name='wifi-ssid', daemon=True)
            self._thread.start()
        return self

    def stop(self):
        self._stop.set()

    def _loop(self):
        while not self._stop.is_set():
            self.refresh()
            self._stop.wait(self.every)
