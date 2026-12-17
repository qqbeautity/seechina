import type { Failure } from "./api.js";

export const labels = {
  name: "Name",
  email: "Email",
  country: "Country / region",
  category: "Creative field",
  platform: "Platform",
  account: "Account",
  followers: "Followers",
  work: "Portfolio (HTTPS)",
} as const;

const fields: Record<string, string> = {
  name: "Enter your name.",
  email: "Enter a valid email address, like name@example.com.",
  country: "Enter your country or region.",
  category: "Enter your creative field.",
  consent: "Please confirm the privacy notice to continue.",
  platform: "enter the platform.",
  account: "enter your account name or handle.",
  followers: "enter followers as a whole number, 0 or more.",
};

// Paths follow the application schema, e.g. accounts.1.followers or works.0.
export function fieldError(path: string) {
  const [group, index, part] = path.split(".");
  const n = Number(index) + 1;
  if (group === "accounts" && part && fields[part])
    return `Account ${n}: ${fields[part]}`;
  if (group === "accounts") return "Add at least one social account.";
  if (group === "works" && index !== undefined)
    return `Portfolio link ${n}: enter a full link starting with https://.`;
  if (group === "works") return "Add at least one portfolio link.";
  return fields[group] ?? "Check the highlighted field.";
}

export function failureMessage(reason: Failure, online = true) {
  if (reason === "network" && !online)
    return "You appear to be offline. Your answers are kept — reconnect, then retry.";
  return {
    invalid: "Some details need attention. Check the form, then retry.",
    conflict: "Your answers changed after an earlier attempt. Please retry.",
    rate_limited: "Too many attempts. Please wait a minute, then retry.",
    unavailable:
      "We couldn't confirm your application. Your answers are kept — please retry.",
    network:
      "We couldn't confirm your application. Your answers are kept — please retry.",
    aborted: "Submission cancelled. Your answers are kept.",
  }[reason];
}

export const storiesText = {
  loading: "Loading stories…",
  failed: "Stories couldn't load. You can still apply.",
  retry: "Retry stories",
  more: "Watch More",
  close: "Close",
  playbackFailed: "This video couldn't play.",
  retryPlayback: "Retry playback",
  play: (title: string, author: string) => `Play ${title} by ${author}`,
};
