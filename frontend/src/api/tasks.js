import http from './http'

export const taskApi = {
  list: (params) => http.get('/tasks', { params }),
  detail: (id) => http.get('/tasks/' + id),
  create: (body, idemKey) =>
    http.post('/tasks', body, idemKey ? { headers: { 'Idempotency-Key': idemKey } } : undefined),
  update: (id, body) => http.put('/tasks/' + id, body),
  changeStatus: (id, body) => http.patch('/tasks/' + id + '/status', body),
  transitions: (id) => http.get('/tasks/' + id + '/transitions'),
  assign: (id, assigneeId) => http.patch('/tasks/' + id + '/assignee', { assigneeId }),
  remind: (id) => http.post('/tasks/' + id + '/remind'),
  events: (id) => http.get('/tasks/' + id + '/events')
}
