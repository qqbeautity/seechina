import { z } from "zod";

// Format only; replace with an enum once operations fixes the channel list.
export const channelCode = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/);
export const channel = z.strictObject({
  source_code: channelCode.optional(),
  medium_code: channelCode.optional(),
  campaign_code: channelCode.optional(),
});
export const tracking = z.strictObject({
  consent: z.literal(true),
  visitor_id: z.uuid(),
  session_id: z.uuid(),
});
const base = z.strictObject({
  event_id: z.uuid(),
  page: z.enum(["/", "/apply"]).optional(),
});
const playback = base.extend({ play_id: z.uuid(), video_id: z.uuid() });
export const event = z.discriminatedUnion("event_name", [
  base.extend({ event_name: z.enum(["page_view", "form_open"]) }),
  base.extend({ event_name: z.literal("form_submit"), request_id: z.uuid() }),
  base.extend({
    event_name: z.literal("join_click"),
    entry: z.enum(["nav", "hero", "footer"]),
  }),
  base.extend({
    event_name: z.literal("video_impression"),
    page_view_id: z.uuid(),
    video_id: z.uuid(),
  }),
  playback.extend({ event_name: z.enum(["video_start", "video_complete"]) }),
  playback.extend({
    event_name: z.literal("video_watch"),
    watched_seconds: z.number().positive().max(86400),
  }),
]);
export const batch = tracking.extend({
  ...channel.shape,
  events: z.array(event).min(1).max(50),
});
export type Event = z.infer<typeof event>;
export type Batch = z.infer<typeof batch>;
export type Channel = z.infer<typeof channel>;
