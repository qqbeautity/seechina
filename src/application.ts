import { z } from 'zod'

const text = z.string().trim().min(1).max(200)
export const application = z.strictObject({
  request_id:z.string().uuid(),
  name:text, email:z.string().trim().email().max(254), country:text, category:text,
  accounts:z.array(z.strictObject({
    platform:text, account:text, followers:z.number().int().nonnegative()
  })).min(1).max(10),
  works:z.array(z.string().max(2048).url().startsWith('https://')).min(1).max(10),
  consent:z.literal(true), privacy_version:text
})
export type Application = z.infer<typeof application>
