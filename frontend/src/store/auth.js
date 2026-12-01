import { reactive } from 'vue'

const TOKEN_KEY = 'tcth.token'
const USER_KEY = 'tcth.user'

function readUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null')
  } catch {
    return null
  }
}

export const auth = reactive({
  token: localStorage.getItem(TOKEN_KEY) || '',
  user: readUser(),
  saveToken(token) {
    this.token = token
    localStorage.setItem(TOKEN_KEY, token)
  },
  save(user, token) {
    this.user = user
    localStorage.setItem(USER_KEY, JSON.stringify(user))
    if (token) this.saveToken(token)
  },
  clear() {
    this.token = ''
    this.user = null
    localStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(USER_KEY)
  }
})
