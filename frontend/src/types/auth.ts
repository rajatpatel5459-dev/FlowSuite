export interface User {
  id: string
  name: string
  email: string
  organization: { id: string; name: string; role: string }
}
