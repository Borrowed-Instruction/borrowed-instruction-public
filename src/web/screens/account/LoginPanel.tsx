import { useId, useState, type FormEvent } from 'react'
import { accountApi } from '../../api'
import { Button, Field, LinkButton, SidePanel, TextInput } from '../../design-system'
import styles from './account.module.css'
import { problemWith } from './useAccount'

type LoginPanelProps = {
  open: boolean
  onClose: () => void
  /** Called once the API has signed the person in, so the screen can ask who they are. */
  onSignedIn: () => void
}

type Mode = 'login' | 'forgot' | 'sent'

const looksLikeEmail = (value: string) => /.+@.+\..+/.test(value.trim())

/** Signing in, and asking for a link to choose a new password. In the alpha, accounts come only from invites, so
    there's no way to register here (decided 2026-11-28). Ported from the prototype's LoginPanel; the wording
    beyond the prototype's is a placeholder until Justin's. */
export function LoginPanel({ open, onClose, onSignedIn }: LoginPanelProps) {
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const id = useId()

  /* A closed panel forgets the password, any error, and which part was showing. */
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (!open) {
      setPassword('')
      setError('')
      setMode('login')
    }
  }

  const switchTo = (next: Mode) => {
    setMode(next)
    setPassword('')
    setError('')
  }

  const signIn = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !looksLikeEmail(email) || password === '') return
    setBusy(true)
    try {
      await accountApi.signIn(email.trim(), password)
      setPassword('')
      setError('')
      onSignedIn()
    } catch (problem) {
      setError(problemWith(problem))
    } finally {
      setBusy(false)
    }
  }

  const askForLink = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !looksLikeEmail(email)) return
    setBusy(true)
    try {
      await accountApi.reset(email.trim())
      setError('')
      setMode('sent')
    } catch (problem) {
      setError(problemWith(problem))
    } finally {
      setBusy(false)
    }
  }

  const emailField = (
    <Field label="Email" htmlFor={`${id}-email`}>
      <TextInput
        id={`${id}-email`}
        type="email"
        autoComplete="email"
        value={email}
        placeholder="you@example.com"
        onChange={(e) => {
          setEmail(e.target.value)
          setError('')
        }}
      />
    </Field>
  )

  return (
    <SidePanel title={mode === 'login' ? 'Login' : 'New password'} open={open} onClose={onClose}>
      {mode === 'login' && (
        <>
          <p className={styles.intro}>
            Anyone may search the fields and look at what is in them. Contributing, curating and leaving a reading are done
            under an account.
          </p>
          <form onSubmit={signIn}>
            {emailField}
            <Field label="Password" htmlFor={`${id}-password`}>
              <TextInput
                id={`${id}-password`}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  setError('')
                }}
              />
            </Field>
            <Button full type="submit" disabled={busy || !looksLikeEmail(email) || password === ''}>
              Login
            </Button>
          </form>
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
          <p className={styles.foot}>
            Forgot your password? <LinkButton onClick={() => switchTo('forgot')}>Get a link to choose a new one</LinkButton>
          </p>
          <p className={styles.foot}>No account yet? Accounts are by invitation for now.</p>
        </>
      )}

      {mode === 'forgot' && (
        <>
          <p className={styles.intro}>Type the email address you sign in with. We'll send it a link to choose a new password.</p>
          <form onSubmit={askForLink}>
            {emailField}
            <Button full type="submit" disabled={busy || !looksLikeEmail(email)}>
              Send the link
            </Button>
          </form>
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
          <p className={styles.foot}>
            <LinkButton onClick={() => switchTo('login')}>Back to Login</LinkButton>
          </p>
        </>
      )}

      {mode === 'sent' && (
        <>
          <p className={styles.intro}>
            If an account uses {email.trim()}, a link to choose a new password is on its way. It can take a few minutes to
            arrive, and works once, within an hour.
          </p>
          <p className={styles.foot}>
            <LinkButton onClick={() => switchTo('login')}>Back to Login</LinkButton>
          </p>
        </>
      )}
    </SidePanel>
  )
}
