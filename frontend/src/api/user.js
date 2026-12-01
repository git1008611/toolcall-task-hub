import http from './http'

export const userApi = {
  login: (body) => http.post('/auth/login', body),
  me: () => http.get('/me'),
  search: (keyword) => http.get('/users', { params: { keyword } })
}
