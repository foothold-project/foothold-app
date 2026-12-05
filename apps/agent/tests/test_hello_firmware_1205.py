"""hello 의 펌웨어 판 (12/05 17:52): 설정 > 시스템이 늘 「받기 전」 이던 것. 실기는 LowState version, 못 읽으면 에이전트 판."""
from types import SimpleNamespace as NS

import pytest

from foothold_agent import AGENT_VERSION
from foothold_agent.go2_direct.feedback import Feedback, lowstate_version
from foothold_agent.go2_direct.server import DriveSession
from foothold_agent.link.session import Session
from test_go2_direct import Clock
from test_go2_feedback import low


def hello(session):
    return next(m for m in session.connect().messages if m.get("t") == "hello")


def test_plain_session_sends_agent_version_instead_of_null():
    assert hello(Session())["firmware"] == f"agent {AGENT_VERSION}"
    assert hello(Session(identity={"agent_version": "mujoco-bridge/0.1.0", "firmware": None}))["firmware"] == "agent mujoco-bridge/0.1.0"


def test_known_firmware_is_kept():
    assert hello(Session(identity={"firmware": "1.1.7"}))["firmware"] == "1.1.7"


@pytest.mark.parametrize("version,expected", [((1, 7), "lowstate 1.7"), ((0, 0), None), ((1,), None),
                                              (None, None), ((-1, 2), None), ((1.5, 2), None)])
def test_lowstate_version_shape(version, expected):
    assert lowstate_version(NS(version=version)) == expected


def drive(version):
    clock = Clock()
    feedback = Feedback("1234-5678", now=clock)
    message = low()
    message.version = version
    feedback.lowstate(message)
    return DriveSession(feedback, now=clock), feedback


def test_real_robot_hello_carries_lowstate_version():
    session, feedback = drive((3, 12))
    assert feedback.firmware == "lowstate 3.12"
    assert hello(session)["firmware"] == "lowstate 3.12"


def test_real_robot_without_version_falls_back_to_agent_version():
    session, _ = drive((0, 0))
    assert hello(session)["firmware"] == f"agent {AGENT_VERSION}"


def test_other_body_lowstate_does_not_set_firmware():
    clock = Clock()
    feedback = Feedback("1234-5678", now=clock)
    message = low(sn=(9, 9))
    message.version = (3, 12)
    feedback.lowstate(message)
    assert feedback.firmware is None
