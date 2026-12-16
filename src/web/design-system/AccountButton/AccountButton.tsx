import { Button } from '../Button/Button'

type AccountButtonProps = {
  signedIn: boolean
  onLogin?: () => void
  onSignOut?: () => void
}

/** Login when nobody is signed in; Sign out when somebody is. */
export function AccountButton({ signedIn, onLogin, onSignOut }: AccountButtonProps) {
  return signedIn ? (
    <Button variant="secondary" onClick={onSignOut}>Sign out</Button>
  ) : (
    <Button variant="secondary" onClick={onLogin}>Login</Button>
  )
}
