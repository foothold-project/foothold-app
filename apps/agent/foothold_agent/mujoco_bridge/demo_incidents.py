"""Opt-in demo incidents for a running MuJoCo mission."""

from foothold_agent.go2_readonly.state import SDK_JOINTS


class DemoIncidents:
    def __init__(self, *, now, temperature, person):
        self.now = now
        self.temperature = temperature
        self.person = person
        self.run_id = None
        self.started = 0
        self.reported_c = None   # highest whole degree reported in this rise
        self.rise = 0
        self.next_temperature = 0
        self.hold_until = 0
        self.person_seen = False

    def velocity(self, runs, binding, velocity, telemetry):
        run = runs.current
        if run is None or run['status'] != 'MOVING' or run['run_id'] != binding.run_id:
            return velocity
        now = self.now()
        if binding.run_id != self.run_id:
            self.run_id = binding.run_id
            self.started = now
            self.hold_until = 0
        if self.temperature and now >= self.next_temperature:
            self.next_temperature = now + 1
            self.observe_temperature(runs, telemetry())
        if self.person and not self.person_seen and now - self.started >= 8 and velocity and any(velocity):
            # Scripted pedestrian enters the active route. Keep feeding fresh zero
            # navigation intents while present so the existing route can continue.
            self.person_seen = True
            self.hold_until = now + 16
            runs._event('DEMO_PERSON_STOP', {'run_id': self.run_id, 'source': 'SIMULATION',
                        'hold_seconds': 16}, severity='error')
        return (0., 0., 0.) if now < self.hold_until else velocity

    def observe_temperature(self, runs, telemetry):
        sample = (telemetry.get('robot_info') or {}).get('temperature')
        if sample is None:
            return
        hottest = [(value, idx) for idx, value in enumerate(sample['joints']) if value is not None]
        if not hottest:
            return
        celsius, joint = max(hottest)
        # The server tiers each report by the org policy (u9_5, 30 ... 110 °C), so report every new
        # whole degree from 50 up, once per rise (at most 61 reports). Cooling below 48 starts a new rise.
        if celsius < 48:
            self.reported_c = None
            return
        step = min(int(celsius), 110)
        if step < 50 or (self.reported_c is not None and step <= self.reported_c):
            return
        if self.reported_c is None:
            self.rise += 1
        self.reported_c = step
        # Codes keep the former fixed split; the server decides the tier from temperature_c.
        warning = celsius >= 60
        runs._event('DEMO_TEMP_WARNING' if warning else 'DEMO_TEMP_CAUTION', {'run_id': self.run_id,
                    'source': 'SIMULATION', 'temperature_c': celsius, 'joint': SDK_JOINTS[joint], 'rise': self.rise},
                    severity='error' if warning else 'warn')
