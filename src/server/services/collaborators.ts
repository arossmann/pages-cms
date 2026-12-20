import { sharedPicture } from '#/server/account/avatar'
import { resolveRepositoryPrincipal } from '#/server/access/repository-policy'
import { AccessDeniedError } from '#/server/access/policy'
import { createGitHubAppApi } from '#/server/github/app'
import {
  listCollaborators,
  inviteCollaborators,
  removeCollaborator,
} from '#/server/collaborators/collaborators'
import type { RepositoryUser } from '#/server/repository/repositories'
import type { RequestServices } from '#/server/context'
import { repositoryTenant } from '#/server/services/context'
import type { ServiceUser } from '#/server/services/context'
import type {
  coordinates,
  inviteRequest,
  removeRequest,
} from '#/shared/requests/collaborator'

async function policy(
  data: ReturnType<typeof coordinates>,
  operation:
    'collaborator.read' | 'collaborator.invite' | 'collaborator.remove',
  services: RequestServices,
  user: RepositoryUser,
) {
  if (data.repositorySource && data.repositorySource !== 'github.com')
    throw new AccessDeniedError(
      { allowed: false, reason: 'feature_unavailable' },
      'Collaborator management is only available for GitHub repositories',
    )
  return {
    operation,
    principal: await resolveRepositoryPrincipal(
      services.repositoryAccess,
      user,
      data,
    ),
    tenant: repositoryTenant(data),
    target: {
      repository: data,
      branch: data.branch,
    },
  }
}

function manager(user: {
  id: string
  name: string
  email: string
  emailVerified: boolean
  githubUsername?: string | null
  image?: string | null
}) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    githubUsername: user.githubUsername ?? null,
    image: user.image ?? null,
  }
}

function installationLookup(services: RequestServices) {
  if (services.installationLookup) return services.installationLookup
  const configuration = services.configuration.githubApp
  return configuration
    ? createGitHubAppApi(configuration).getRepositoryInstallation
    : undefined
}

export async function readCollaborators(
  services: RequestServices,
  user: ServiceUser,
  data: ReturnType<typeof coordinates>,
) {
  return services.access.execute(
    await policy(data, 'collaborator.read', services, manager(user)),
    async () => {
      const rows = await listCollaborators(
        services.database,
        manager(user),
        data.owner,
        data.repo,
        services.repositoryAccess,
        installationLookup(services),
        data.repoId,
      )
      return Promise.all(
        rows.map(async (row) => ({
          ...row,
          image: await sharedPicture(services, user.id, row.image),
        })),
      )
    },
  )
}

export async function addCollaborators(
  services: RequestServices,
  user: ServiceUser,
  data: ReturnType<typeof inviteRequest>,
) {
  return services.access.execute(
    await policy(data, 'collaborator.invite', services, manager(user)),
    async () => {
      const rows = await inviteCollaborators({
        database: services.database,
        emailProvider: services.emailProvider,
        baseUrl: services.configuration.auth.baseUrl,
        defaultLanguage: services.configuration.defaultLanguage,
        inviteLimits: services.configuration.inviteLimits,
        user: manager(user),
        owner: data.owner,
        repo: data.repo,
        repoId: data.repoId,
        emails: data.emails,
        waitUntil: services.waitUntil,
        repositoryAccess: services.repositoryAccess,
        installationLookup: installationLookup(services),
      })
      if (rows.length)
        services.onCollaboratorsInvited?.(user.id, services.waitUntil)
      return Promise.all(
        rows.map(async (row) => ({
          ...row,
          image: await sharedPicture(services, user.id, row.image),
        })),
      )
    },
  )
}

export async function deleteCollaborator(
  services: RequestServices,
  user: ServiceUser,
  data: ReturnType<typeof removeRequest>,
) {
  return services.access.execute(
    await policy(data, 'collaborator.remove', services, manager(user)),
    async () => {
      const removed = await removeCollaborator({
        database: services.database,
        user: manager(user),
        owner: data.owner,
        repo: data.repo,
        repoId: data.repoId,
        id: data.id,
        waitUntil: services.waitUntil,
        repositoryAccess: services.repositoryAccess,
        installationLookup: installationLookup(services),
      })
      return { id: removed.id }
    },
  )
}
