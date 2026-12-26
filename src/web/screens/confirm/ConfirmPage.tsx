import { useEffect, useId, useState, type FormEvent } from 'react'
import { typedHandle } from '../../../shared/account'
import { confirmInput } from '../../../shared/auth'
import { accountApi, ApiError } from '../../api'
import { contactAddresses } from '../../contact'
import { Button, Field, TextInput } from '../../design-system'
import styles from './ConfirmPage.module.css'
import panel from '../account/account.module.css'
import { CodeForm } from '../account/CodeForm'
import { passwordProblem } from '../account/passwords'
import { problemWith } from '../account/useAccount'

type Link = { tokenHash: string; type: 'invite' | 'recovery' }

type Step =
  /** The address has no token, or not one BI sends. */
  | { kind: 'broken' }
  /** Asking who, if anyone, is signed in here already. */
  | { kind: 'checking' }
  /** Waiting for the button: an email scanner opening the link mustn't use it up. */
  | { kind: 'ready'; signedInAs: string | null }
  /** The link has run out, or was used already. */
  | { kind: 'used' }
  /** The link was right, and the person has an authenticator app on: its code comes before the password. */
  | { kind: 'code' }
  /** Signed in from the link: now the password (and, from an invite, the username). */
  | { kind: 'choose'; handle: string }
  | { kind: 'done'; handle: string }

/** Reads the token Supabase Auth put after the # in BI's email links: /confirm#token_hash=…&type=invite. */
function readLink(hash: string): Link | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const checked = confirmInput.safeParse({ tokenHash: params.get('token_hash'), type: params.get('type') })
  return checked.success ? checked.data : null
}

/** The page every email link opens (vercel.json serves the app for /confirm). An invite signs the new person in,
    then asks for a username (the random one is offered) and a password; a reset signs the person in, then asks for
    a new password. The token never leaves the page except in the button's request to the API: it's taken out of
    the address at once, and the page sends no referrer. Placeholder wording until Justin's. */
export function ConfirmPage() {
  const [link] = useState(() => readLink(window.location.hash))
  const [step, setStep] = useState<Step>(() => (link === null ? { kind: 'broken' } : { kind: 'checking' }))
  const [handle, setHandle] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [passwordSaved, setPasswordSaved] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const id = useId()
  const invite = link?.type === 'invite'

  /* The token goes from the address bar and the history at once. */
  useEffect(() => {
    if (window.location.hash !== '') window.history.replaceState(null, '', window.location.pathname)
  }, [])

  /* Someone already signed in here is told before the link signs them out (the security review of pull request #9). */
  useEffect(() => {
    if (link === null) return
    const controller = new AbortController()
    accountApi.me({ signal: controller.signal }).then(
      (me) => {
        if (!controller.signal.aborted) setStep({ kind: 'ready', signedInAs: me.handle })
      },
      () => {
        if (!controller.signal.aborted) setStep({ kind: 'ready', signedInAs: null })
      },
    )
    return () => controller.abort()
  }, [link])

  const acceptLink = async () => {
    if (link === null || busy) return
    setBusy(true)
    setError('')
    let codeNeeded = false
    try {
      codeNeeded = !(await accountApi.confirm(link.tokenHash, link.type)).signedIn
    } catch (problem) {
      setBusy(false)
      if (problem instanceof ApiError && problem.status === 400) {
        setStep({ kind: 'used' })
      } else {
        setError(problemWith(problem))
      }
      return
    }
    if (codeNeeded) {
      setBusy(false)
      setStep({ kind: 'code' })
      return
    }
    try {
      await choose()
    } catch (problem) {
      setError(problemWith(problem))
    } finally {
      setBusy(false)
    }
  }

  /* Signed in: on to the password. */
  const choose = async () => {
    const me = await accountApi.me()
    setHandle(me.handle)
    setStep({ kind: 'choose', handle: me.handle })
  }

  const giveCode = async (code: string) => {
    await accountApi.code(code)
    await choose()
  }

  const finish = async (event: FormEvent) => {
    event.preventDefault()
    if (step.kind !== 'choose' || busy) return
    const typed = typedHandle.safeParse(handle)
    if (invite && !typed.success) {
      setError(typed.error.issues[0]?.message ?? 'Choose another username.')
      return
    }
    if (!passwordSaved) {
      const problem = passwordProblem(password, again)
      if (problem) {
        setError(problem)
        return
      }
    }
    setBusy(true)
    setError('')
    try {
      if (!passwordSaved) {
        await accountApi.update({ password })
        setPasswordSaved(true)
        setPassword('')
        setAgain('')
      }
      let name = step.handle
      if (invite && typed.success && typed.data !== step.handle) {
        const answer = await accountApi.update({ handle: typed.data })
        if ('handle' in answer) name = answer.handle
      }
      setStep({ kind: 'done', handle: name })
    } catch (problem) {
      setError(problemWith(problem))
    } finally {
      setBusy(false)
    }
  }

  const errorLine = error && (
    <p className={panel.error} role="alert">
      {error}
    </p>
  )

  return (
    <main className={styles.page}>
      <a className={styles.home} href="/">
        Borrowed Instruction
      </a>
      <div className={styles.column}>
        {step.kind === 'broken' && (
          <>
            <h1 className={styles.title}>This link isn't complete</h1>
            <p className={panel.intro}>Open it again from the email. If it still doesn't work, ask for a new one.</p>
          </>
        )}

        {step.kind === 'checking' && <p className={panel.intro}>One moment…</p>}

        {step.kind === 'ready' && (
          <>
            <h1 className={styles.title}>{invite ? 'Your invitation' : 'Choose a new password'}</h1>
            <p className={panel.intro}>
              {step.signedInAs !== null
                ? `You're signed in here as ${step.signedInAs}. This link signs in to the account it was sent for, and signs you out of ${step.signedInAs} first.`
                : invite
                  ? 'You were invited to Borrowed Instruction. Accept, then choose a username and a password.'
                  : 'Continue, then choose a new password for your account.'}
            </p>
            <Button full onClick={acceptLink} disabled={busy}>
              {invite ? 'Accept the invitation' : 'Continue'}
            </Button>
            {errorLine}
          </>
        )}

        {step.kind === 'used' && (
          <>
            <h1 className={styles.title}>This link has run out</h1>
            <p className={panel.intro}>
              {invite
                ? 'It was used already, or it has run out. Ask whoever invited you to send a new one.'
                : 'It was used already, or it has run out. Ask for a new one from Login, on Borrowed Instruction.'}
            </p>
            <a className={styles.next} href="/">
              Go to Borrowed Instruction
            </a>
          </>
        )}

        {step.kind === 'code' && (
          <>
            <h1 className={styles.title}>Your code</h1>
            <p className={panel.intro}>Your account has two-factor sign-in on. Give the code from your authenticator app to go on.</p>
            <CodeForm button="Continue" full onCode={giveCode} />
            <p className={panel.foot}>Lost your phone? Write to {contactAddresses.hello}.</p>
          </>
        )}

        {step.kind === 'choose' && (
          <>
            <h1 className={styles.title}>{invite ? 'Welcome' : 'Choose a new password'}</h1>
            <p className={panel.intro}>You're signed in as {step.handle}.</p>
            <form onSubmit={finish}>
              {invite && (
                <Field
                  label="Username"
                  htmlFor={`${id}-handle`}
                  note="We picked this one for you. Keep it, or type your own: 3 to 24 letters and digits, starting with a letter."
                >
                  <TextInput
                    id={`${id}-handle`}
                    autoComplete="username"
                    value={handle}
                    onChange={(e) => {
                      setHandle(e.target.value)
                      setError('')
                    }}
                  />
                </Field>
              )}
              {passwordSaved ? (
                <p className={panel.done}>Your password is saved.</p>
              ) : (
                <>
                  <Field label={invite ? 'Password' : 'New password'} htmlFor={`${id}-password`} note="At least 12 characters.">
                    <TextInput
                      id={`${id}-password`}
                      type="password"
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value)
                        setError('')
                      }}
                    />
                  </Field>
                  <Field label="Password again" htmlFor={`${id}-again`}>
                    <TextInput
                      id={`${id}-again`}
                      type="password"
                      autoComplete="new-password"
                      value={again}
                      onChange={(e) => {
                        setAgain(e.target.value)
                        setError('')
                      }}
                    />
                  </Field>
                </>
              )}
              <Button full type="submit" disabled={busy}>
                {invite ? 'Join Borrowed Instruction' : 'Save the new password'}
              </Button>
            </form>
            {errorLine}
          </>
        )}

        {step.kind === 'done' && (
          <>
            <h1 className={styles.title}>{invite ? `Welcome, ${step.handle}` : 'Your password is changed'}</h1>
            <p className={panel.intro}>
              {invite
                ? 'Your account is ready, and you\'re signed in.'
                : 'You\'re signed in. Anywhere else you were signed in has been signed out.'}
            </p>
            <a className={styles.next} href="/">
              Go to Borrowed Instruction
            </a>
          </>
        )}
      </div>
    </main>
  )
}
