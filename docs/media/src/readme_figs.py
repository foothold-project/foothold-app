"""README 2 차 그림 생성기 (lab 계보 · app 정책 경로). go2 curriculum.html 과 같은 꼴.
렌더: google-chrome --headless=new --hide-scrollbars --force-device-scale-factor=2 --window-size=W,H --screenshot=X.png file://X.html
"""
import sys
from pathlib import Path

PAPER, INK, MUTED, SOFT, RULE, BAND = "#f6f5f1", "#161c26", "#4a5566", "#8a93a0", "#c9c6bd", "#ebe9e3"
ACC, ACC_INK, ACC_TINT = "#0e7a6e", "#0b6459", "#e3f0ec"
SANS = "Noto Sans KR, sans-serif"
MONO = "Geist Mono, Noto Sans KR, monospace"
HEAD = ('<!DOCTYPE html><html lang="{lang}"><head><meta charset="UTF-8">'
        '<link href="https://fonts.googleapis.com/css2?family=Geist+Mono:wght@500&family=Noto+Sans+KR:wght@400;600;700&display=swap" rel="stylesheet">'
        '<style>body{{margin:0;background:{p}}}svg{{display:block}}</style></head><body>')


def esc(s):
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def box(x, y, w, h, name, subs, accent=False, dashed=False, mono_first=False):
    fill = ACC_TINT if accent else "#ffffff"
    stroke = ACC if accent else INK
    dash = ' stroke-dasharray="5,4"' if dashed else ""
    o = [f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="{PAPER}"/>',
         f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="{fill}" stroke="{stroke}" stroke-width="{1.6 if accent else 1.2}"{dash}/>',
         f'<text x="{x+12}" y="{y+24}" font-size="14" font-weight="700" fill="{ACC_INK if accent else INK}" font-family="{SANS}">{esc(name)}</text>']
    for i, s in enumerate(subs):
        fam = MONO if (mono_first and i == 0) else SANS
        o.append(f'<text x="{x+12}" y="{y+44+i*17}" font-size="11.5" fill="{MUTED}" font-family="{fam}">{esc(s)}</text>')
    return "\n".join(o)


def arrow(d, accent=False, dashed=False):
    c = ACC if accent else MUTED
    m = "a-acc" if accent else "a"
    dash = ' stroke-dasharray="5,4"' if dashed else ""
    return f'<path d="{d}" fill="none" stroke="{c}" stroke-width="1.4"{dash} marker-end="url(#{m})"/>'


DEFS = (f'<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">'
        f'<path d="M0,0 L10,5 L0,10 z" fill="{MUTED}"/></marker>'
        f'<marker id="a-acc" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">'
        f'<path d="M0,0 L10,5 L0,10 z" fill="{ACC}"/></marker></defs>')


def label(x, y, s, anchor="start"):
    w = len(s) * 7.2 + 12
    x0 = x - (w / 2 if anchor == "middle" else 6)
    return (f'<rect x="{x0:.0f}" y="{y-13}" width="{w:.0f}" height="18" fill="{PAPER}"/>'
            f'<text x="{x}" y="{y}" font-size="11" fill="{MUTED}" font-family="{MONO}" text-anchor="{anchor}">{esc(s)}</text>')


def svg(slug, W, H, title, desc, body, lang):
    return (HEAD.format(lang=lang, p=PAPER) +
            f'<svg viewBox="0 0 {W} {H}" width="{W}" height="{H}" xmlns="http://www.w3.org/2000/svg" role="img" '
            f'aria-labelledby="{slug}-title {slug}-desc"><title id="{slug}-title">{esc(title)}</title>'
            f'<desc id="{slug}-desc">{esc(desc)}</desc>{DEFS}<rect width="100%" height="100%" fill="{PAPER}"/>'
            f'{body}</svg></body></html>')


# ---------- lab: 실험 계보 ----------
T = {
 "ko": dict(
  head="FOOTHOLD 학습 계보 · 가로는 순서 (칸 너비는 학습량이 아니다)",
  cols=["8 ~ 9 월", "10 월", "11 월 초", "11 월 중 ~ 말", "12 월"],
  lanes=["MVP · rsl_rl", "START 보행", "HiPAN 항법", "AME-2"],
  mvp=("MVP v1 · v2", ["NVIDIA 저장본에서 이어 배움", "처음 보는 8 지형 88.5 %"]),
  s1=("처음부터 다시", ["EX-34 ~ 39", "부모 저장본을 이어 붙임"]),
  s2=("EX-40 · EX-41", ["m0 부터 한 판으로", "기본 명령 13 · m12000"]),
  s3=("EX-42", ["복원 지도 · 느린 걸음", "지형 묶음 · E2b 20,650"]),
  s4=("START m20900", ["11/29 정본 채택", "실기 Go2 X 에서 걸음"]),
  h=("HiPAN E m5750", ["12/06 정본 · 상위 항법", "세 시드 도달 0.584"]),
  a1=("v1 ~ v14 직접 구현", ["9/24 ~ 10/7", "평지 목표 도달 85.10 %"]),
  a2=("teacher m30001", ["공개 코드를 Go2 로 이식", "12 지형 목표 도달 90.00 %"]),
  a3=("student · mapper", ["12/03 Jetson 설치", "실기 보행 검증 전"]),
  l_scratch="처음부터", l_low="하위 보행", l_distill="증류",
  title="FOOTHOLD 학습 계보", desc="MVP rsl_rl 단계에서 처음부터 학습으로 돌아선 뒤 START 정본 m20900 에 이르고, HiPAN 과 AME-2 가 나란히 간 순서"),
 "en": dict(
  head="FOOTHOLD training lineage · order left to right (column width is not training volume)",
  cols=["Aug ~ Sep", "Oct", "early Nov", "mid ~ late Nov", "Dec"],
  lanes=["MVP · rsl_rl", "START gait", "HiPAN nav", "AME-2"],
  mvp=("MVP v1 · v2", ["fine-tuned NVIDIA checkpoint", "8 unseen terrains 88.5 %"]),
  s1=("Back to scratch", ["EX-34 ~ 39", "chained parent checkpoints"]),
  s2=("EX-40 · EX-41", ["one run from m0", "13 base commands · m12000"]),
  s3=("EX-42", ["recon map · slow walk", "terrain groups · E2b 20,650"]),
  s4=("START m20900", ["adopted 11/29", "walks on the real Go2 X"]),
  h=("HiPAN E m5750", ["adopted 12/06 · navigation", "3-seed reach 0.584"]),
  a1=("v1 ~ v14 own build", ["9/24 ~ 10/7", "flat goal reach 85.10 %"]),
  a2=("teacher m30001", ["public code ported to Go2", "90.00 % goal reach"]),
  a3=("student · mapper", ["on Jetson 12/03", "no real-robot walk yet"]),
  l_scratch="FROM SCRATCH", l_low="LOW-LEVEL", l_distill="DISTILL",
  title="FOOTHOLD training lineage", desc="From the MVP rsl_rl stage to scratch training and the START m20900 policy, with HiPAN and AME-2 running alongside"),
}


def lab(lang):
    t = T[lang]
    W, H = 1120, 500
    X0, CW, BW, BH = 160, 188, 172, 76
    cx = lambda i: X0 + i * CW
    Y = {"mvp": 100, "start": 196, "hipan": 292, "ame": 388}
    o = [f'<text x="40" y="40" font-size="13" fill="{MUTED}" font-family="{SANS}">{esc(t["head"])}</text>']
    for i, c in enumerate(t["cols"]):
        o.append(f'<text x="{cx(i)}" y="80" font-size="11" fill="{MUTED}" font-family="{MONO}">{esc(c)}</text>')
        o.append(f'<line x1="{cx(i)-8}" y1="88" x2="{cx(i)-8}" y2="472" stroke="{RULE}" stroke-width="0.8" stroke-dasharray="2,3"/>')
    for (k, y), name in zip(Y.items(), t["lanes"]):
        o.append(f'<rect x="32" y="{y}" width="{W-64}" height="{BH}" fill="{BAND}" opacity="0.55"/>')
        o.append(f'<text x="40" y="{y+BH/2+5}" font-size="12.5" font-weight="600" fill="{INK}" font-family="{SANS}">{esc(name)}</text>')
    ym = lambda k: Y[k] + BH // 2
    # arrows first
    a = []
    a.append(arrow(f"M{cx(0)+BW} {ym('mvp')} H{cx(1)+BW//2-8} Q{cx(1)+BW//2} {ym('mvp')} {cx(1)+BW//2} {ym('mvp')+8} V{Y['start']-2}"))
    for i in (1, 2, 3):
        a.append(arrow(f"M{cx(i)+BW} {ym('start')} H{cx(i+1)-2}", accent=(i == 3)))
    a.append(arrow(f"M{cx(4)+BW//2} {Y['start']+BH} V{Y['hipan']-2}"))
    a.append(arrow(f"M{cx(1)+BW} {ym('ame')} H{cx(3)-2}"))
    a.append(arrow(f"M{cx(3)+BW} {ym('ame')} H{cx(4)-2}"))
    o += a
    o.append(label(cx(1) + BW // 2 + 10, ym('mvp') + 34, t["l_scratch"]))
    o.append(label(cx(4) + BW // 2 + 10, Y['start'] + BH + 16, t["l_low"]))
    o.append(box(cx(0), Y["mvp"], BW, BH, *t["mvp"]))
    o.append(box(cx(1), Y["start"], BW, BH, *t["s1"]))
    o.append(box(cx(2), Y["start"], BW, BH, *t["s2"]))
    o.append(box(cx(3), Y["start"], BW, BH, *t["s3"]))
    o.append(box(cx(4), Y["start"], BW, BH, *t["s4"], accent=True))
    o.append(box(cx(4), Y["hipan"], BW, BH, *t["h"]))
    o.append(box(cx(1), Y["ame"], BW, BH, *t["a1"], dashed=True))
    o.append(box(cx(3), Y["ame"], BW, BH, *t["a2"], accent=True))
    o.append(box(cx(4), Y["ame"], BW, BH, *t["a3"]))
    return svg("lab-lineage", W, H, t["title"], t["desc"], "\n".join(o), lang), (W, H)


# ---------- app: 정책 파일 한 벌이 세 자리로 ----------
P = {
 "ko": dict(
  head="정책 파일은 한 벌을 받아 세 자리에서 같은 파일로 읽는다",
  lab=("학습 저장본", ["foothold-lab · .pt", "START m20900"]),
  bundle=("ONNX 묶음", ["contract.json · SHA256SUMS", "시험 벡터 · Release policies-1210"]),
  web=("브라우저 시뮬", ["apps/web · onnxruntime-web", "11/29 시험 벡터 20 스텝 대조"]),
  sim=("서버 시뮬 로봇", ["apps/simagent · MuJoCo", "발표 운영 서버 8830"]),
  jet=("Jetson 실행기", ["ort_policy.cpp · sha256 고정", "11/29 실기 읽기 확인"]),
  l1="변환", foot="Jetson 실행기와 에이전트는 sha256 이 다른 파일을 읽지 않는다",
  title="정책 파일 한 벌이 세 자리로", desc="학습 저장본을 ONNX 묶음으로 바꾸고, 그 한 벌을 브라우저 시뮬 · 서버 시뮬 · Jetson 실행기가 같은 파일로 읽는 구조"),
 "en": dict(
  head="One policy bundle, read as the same file in three places",
  lab=("Checkpoint", ["foothold-lab · .pt", "START m20900"]),
  bundle=("ONNX bundle", ["contract.json · SHA256SUMS", "test vectors · Release policies-1210"]),
  web=("Browser sim", ["apps/web · onnxruntime-web", "11/29 20-step vector check"]),
  sim=("Server sim robots", ["apps/simagent · MuJoCo", "demo server on port 8830"]),
  jet=("Jetson runner", ["ort_policy.cpp · pinned sha256", "11/29 load check on robot"]),
  l1="EXPORT", foot="The Jetson runner and agent refuse any file whose sha256 does not match",
  title="One policy bundle in three places", desc="A training checkpoint becomes an ONNX bundle that the browser sim, the server sim and the Jetson runner all read as the same file"),
}


def app(lang):
    t = P[lang]
    W, H = 1040, 400
    BW, BH = 252, 76
    xl, xb, xr = 40, 380, 764
    yr = [84, 184, 284]
    yb = 184
    o = [f'<text x="40" y="40" font-size="13" fill="{MUTED}" font-family="{SANS}">{esc(t["head"])}</text>']
    o.append(arrow(f"M{xl+BW} {yb+BH//2} H{xb-2}"))
    o.append(label(xl + BW + 12, yb + BH // 2 - 10, t["l1"]))
    ys = [yb + 19, yb + 38, yb + 57]
    for i, y in enumerate(yr):
        yt = y + BH // 2
        mid = 684 + (i - 1) * 16
        if ys[i] == yt:
            d = f"M{xb+BW} {ys[i]} H{xr-2}"
        else:
            s = 1 if yt > ys[i] else -1
            d = (f"M{xb+BW} {ys[i]} H{mid-8} Q{mid} {ys[i]} {mid} {ys[i]+8*s} V{yt-8*s} "
                 f"Q{mid} {yt} {mid+8} {yt} H{xr-2}")
        o.append(arrow(d, accent=(i == 2)))
    o.append(box(xl, yb, BW, BH, *t["lab"]))
    o.append(box(xb, yb, BW, BH, *t["bundle"], accent=True))
    o.append(box(xr, yr[0], BW, BH, *t["web"]))
    o.append(box(xr, yr[1], BW, BH, *t["sim"]))
    o.append(box(xr, yr[2], BW, BH, *t["jet"], accent=False))
    o.append(f'<text x="40" y="{H-24}" font-size="12" fill="{MUTED}" font-family="{SANS}">{esc(t["foot"])}</text>')
    return svg("app-policy-path", W, H, t["title"], t["desc"], "\n".join(o), lang), (W, H)


if __name__ == "__main__":
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    for lang in ("ko", "en"):
        for name, fn in (("lab-lineage", lab), ("app-policy-path", app)):
            html, (w, h) = fn(lang)
            suffix = "" if lang == "ko" else ".en"
            (out / f"{name}{suffix}.html").write_text(html, encoding="utf-8")
            print(f"{name}{suffix} {w} {h}")
