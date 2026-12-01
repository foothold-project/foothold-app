export const apiRoutes = new Set([
  'POST /api/v1/auth/login', 'POST /api/v1/auth/logout', 'GET /api/v1/auth/session',
  'GET /api/v1/sites', 'GET /api/v1/me', 'GET /api/v1/robots', 'GET /api/v1/dashboard', 'GET /api/v1/notifications',
]);
export const screenSocket = '/api/v1/ws';
export const routeOf = (req) => (req.url || '').split('?', 1)[0];

export function json(res, status, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}
export function rejectUpgrade(socket, status) {
  const text = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 502: 'Bad Gateway' };
  socket.end('HTTP/1.1 ' + status + ' ' + text[status] + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
}
