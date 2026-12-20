import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useLocation } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { templateSearch } from '#/shared/repository-templates'
import { Button } from '#/components/ui/button'
import { Spinner } from '#/components/ui/spinner'

export function GitHubReconnectActions({
  retry,
  retrying,
  provider = 'github',
}: {
  retry: () => void
  retrying: boolean
  provider?: 'github' | 'forgejo'
}) {
  const { t } = useLingui()
  const providerName = provider === 'github' ? 'GitHub' : 'Forgejo'
  const queryClient = useQueryClient()
  const { callbackError, template } = useLocation({
    select: ({ searchStr }) => {
      const search = new URLSearchParams(searchStr)
      return {
        callbackError:
          search.get(`${provider}Reconnect`) === 'true'
            ? search.get('error')
            : null,
        template: templateSearch(Object.fromEntries(search)).template,
      }
    },
  })
  const [pending, setPending] = useState<'reconnect' | 'sign-out' | null>(null)
  const busy = pending !== null || retrying

  async function recover(action: 'reconnect' | 'sign-out') {
    setPending(action)
    try {
      const { authClient } = await import('#/client/api/auth')
      if (action === 'reconnect') {
        const result = await authClient.linkSocial({
          provider,
          callbackURL: template ? `/?template=${template}` : '/',
          errorCallbackURL: template
            ? `/?${provider}Reconnect=true&template=${template}`
            : `/?${provider}Reconnect=true`,
          disableRedirect: true,
        })
        if (result.error || !result.data.url)
          throw new Error(`${providerName} reconnection failed`)
        window.location.assign(result.data.url)
      } else {
        const result = await authClient.signOut()
        if (result.error) throw result.error
        await queryClient.cancelQueries()
        queryClient.clear()
        window.location.assign('/sign-in')
      }
    } catch {
      const { notifyError } = await import('#/lib/notifications')
      notifyError(
        null,
        action === 'reconnect'
          ? provider === 'github'
            ? t`GitHub connection is temporarily unavailable.`
            : t`Forgejo connection is temporarily unavailable.`
          : t`Could not sign out. Try again.`,
      )
      setPending(null)
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      {callbackError ? (
        <p className="mb-2 w-full text-sm text-destructive" role="alert">
          {provider === 'github'
            ? callbackError === 'email_does_not_match'
              ? t`Your GitHub email address must match your Pages CMS email address.`
              : t`Could not reconnect GitHub. Try again.`
            : t`Could not reconnect Forgejo. Try again.`}
        </p>
      ) : null}
      <Button
        type="button"
        size="sm"
        disabled={busy}
        aria-busy={retrying}
        onClick={() => void retry()}
      >
        <Trans>Try again</Trans>
        {retrying ? <Spinner aria-hidden="true" /> : null}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        aria-busy={pending === 'reconnect'}
        onClick={() => void recover('reconnect')}
      >
        {provider === 'github' ? (
          <Trans>Reconnect GitHub</Trans>
        ) : (
          <Trans>Reconnect Forgejo</Trans>
        )}
        {pending === 'reconnect' ? <Spinner aria-hidden="true" /> : null}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        aria-busy={pending === 'sign-out'}
        onClick={() => void recover('sign-out')}
      >
        <Trans>Sign out</Trans>
        {pending === 'sign-out' ? <Spinner aria-hidden="true" /> : null}
      </Button>
    </div>
  )
}
