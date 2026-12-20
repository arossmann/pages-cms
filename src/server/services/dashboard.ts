import { isDeploymentAdmin } from '#/server/admin/access'
import { UserError } from '#/server/http'
import type { RequestServices } from '#/server/context'
import type { ServiceUser } from '#/server/services/context'
import type { parseRepositorySearch } from '#/shared/repository-search'
import type { RepositoryAccount } from '#/server/repository/repositories'
import type { parseTemplateCopy } from '#/shared/requests/repository-template'

function accountTenant(account: RepositoryAccount) {
  return account.source && account.source !== 'github.com'
    ? { type: 'installation' as const, id: account.source }
    : { type: 'installation' as const, id: String(account.installationId) }
}

export async function dashboardData(
  services: RequestServices,
  user: ServiceUser,
) {
  const { accounts, githubAccountId, forgejoAccountId } =
    await services.access.execute(
      {
        operation: 'repository.list',
        principal: { type: 'user', id: user.id },
        tenant: { type: 'deployment', id: services.configuration.auth.baseUrl },
        facts: { hasGithubIdentity: Boolean(user.githubUsername) },
      },
      () => services.repositories.getAccountAccess(user),
    )
  return {
    user: { ...user, image: user.image ?? null },
    accounts,
    githubConnected: githubAccountId !== null,
    forgejoConnected: forgejoAccountId != null,
    isAdmin: isDeploymentAdmin(user, services.configuration.adminEmails),
    githubAppInstallAvailable: Boolean(services.configuration.githubAppName),
  }
}

export async function listAccountRepositories(
  services: RequestServices,
  user: ServiceUser,
  data: ReturnType<typeof parseRepositorySearch>,
) {
  return services.access.execute(
    {
      operation: 'repository.list',
      principal: { type: 'user', id: user.id },
      tenant: accountTenant(data.account),
      facts: { account: data.account.login, keyword: data.keyword },
    },
    () =>
      services.repositories.listRepositories(user, data.account, data.keyword),
  )
}

export async function copyTemplate(
  services: RequestServices,
  user: ServiceUser,
  data: ReturnType<typeof parseTemplateCopy>,
) {
  const installationId = data.account.installationId
  if (
    installationId === undefined ||
    (data.account.source && data.account.source !== 'github.com')
  )
    throw new UserError('Repository templates are only available for GitHub')
  return services.access.executeQuota(
    {
      operation: 'repository.create',
      principal: { type: 'user', id: user.id },
      tenant: {
        type: 'installation',
        id: String(installationId),
      },
      facts: {
        account: data.account.login,
        template: `${data.templateOwner}/${data.templateRepo}`,
      },
    },
    crypto.randomUUID(),
    () =>
      services.repositories.createFromTemplate(user, {
        installationId,
        owner: data.account.login,
        repo: data.name,
        private: data.private,
        templateOwner: data.templateOwner,
        templateRepo: data.templateRepo,
      }),
  )
}
