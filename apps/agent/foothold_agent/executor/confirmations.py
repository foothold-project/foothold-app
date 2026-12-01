"""Read a recorded operator decision over the data-only scenario origin."""
from concurrent.futures import ThreadPoolExecutor
from urllib.error import HTTPError
from urllib.request import Request, build_opener

from foothold_agent.phone.tickets import json_object, uuid
from .photos import NoRedirect


class ConfirmationClient:
    def __init__(self, origin, token):
        self.origin, self.token = origin, token
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='run-confirmation')
        self.pending = None

    def poll(self, run, confirmation):
        if self.pending is not None and not self.pending.done():
            return None
        url = f'{self.origin}/api/v1/agent/runs/{uuid(run)}/confirmations/{uuid(confirmation)}'

        def load():
            try:
                request = Request(url, headers={'Authorization': 'Bearer ' + self.token})
                with build_opener(NoRedirect).open(request, timeout=2) as reply:
                    data = json_object(reply.read(1025))
            except HTTPError as exc:
                if exc.code == 404:
                    return None  # request can still be in the ordered journal
                raise
            if set(data) != {'approved'} or (data['approved'] is not None and type(data['approved']) is not bool):
                raise ValueError('invalid operator response')
            return data['approved']

        self.pending = self.pool.submit(load)
        return self.pending

    def close(self):
        self.pool.shutdown(wait=False, cancel_futures=True)
