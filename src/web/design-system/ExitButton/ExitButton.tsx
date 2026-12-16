import type { ButtonHTMLAttributes } from 'react'
import { Button } from '../Button/Button'

/** The one way out of a full page: outlined EXIT, top right. */
export function ExitButton({ children = 'Exit', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <Button variant="secondary" {...rest}>{children}</Button>
}
