"""Opt-in demo incidents for a running MuJoCo mission."""

from foothold_agent.go2_readonly.state import SDK_JOINTS


class DemoIncidents:
    def __init__(self, *, now, temperature, person):
        self.now = now
        self.temperature = temperature
        self.person = person
        self.run_id = None
        self.started = 0
        self.thermal_level = 0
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
        level = 2 if celsius >= 60 else 1 if celsius >= 50 else 0
        if level > self.thermal_level:
            # Emit the current tier only. A warm restart may already be at warning.
            code = 'DEMO_TEMP_WARNING' if level == 2 else 'DEMO_TEMP_CAUTION'
            runs._event(code, {'run_id': self.run_id, 'source': 'SIMULATION',
                        'temperature_c': celsius, 'joint': SDK_JOINTS[joint]},
                        severity='error' if level == 2 else 'warn')
        if level > self.thermal_level or celsius < (58 if self.thermal_level == 2 else 48):
            self.thermal_level = level
