import { Hono } from 'hono/quick'
import type { ApiEnvironment } from './shared'
import { githubWebhookResponse } from '#/server/github/webhook-response'
import { forgejoWebhookResponse } from '#/server/forgejo/webhook-response'

const router = new Hono<ApiEnvironment>()

router.post('/api/webhook/github', (context) =>
  githubWebhookResponse(context.req.raw, context.env.getServices()),
)

router.post('/api/webhook/forgejo', (context) =>
  forgejoWebhookResponse(context.req.raw, context.env.getServices()),
)

export default router
