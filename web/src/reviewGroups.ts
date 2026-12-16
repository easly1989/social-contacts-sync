import { hasChoice, perNetwork, photoCandidates, ProfilePick, wantsPhotoFor } from "./profilePick";
import { ProfileSuggestion, SourceId } from "../../interfaces/api";

/*
  The review inbox's three groups (issue #118):
  - safe: every profile is a good name match and alone on its network, and what to do with the photo is clear;
  - look: anything else with a choice to make (several candidates, a low score, a photo that would replace another one);
  - none: nothing found yet for the contact.
*/

export type ReviewGroup = "safe" | "look" | "none";

/** The score from which a profile is safe to link without a look. */
export const safeScore = 0.9;

/** What to do with the photo is clear: a single photo to use, or the preferred source has one among several. */
function photoIsClear(suggestion: ProfileSuggestion, pick: ProfilePick, preferred?: SourceId): boolean {
  // Only a contact that wants a photo gets one without a look; one with a photo of its own is a different case (below).
  if (!wantsPhotoFor(suggestion)) return true;
  const offered = photoCandidates(suggestion).filter((o) => !o.suggested || pick.ticked.includes(o.id));
  return offered.length <= 1 || (preferred !== undefined && offered.some((o) => o.queued?.source === preferred));
}

export function groupOf(suggestion: ProfileSuggestion, pick: ProfilePick, preferred?: SourceId): ReviewGroup {
  const changed = suggestion.queue?.kind === "changed";
  if (!changed && !suggestion.candidates.length && !photoCandidates(suggestion).length) return "none";
  if (changed) return "look";
  // A sync's photo for a contact that has one: replacing it is the user's call.
  if (suggestion.queue?.kind === "photo" && !wantsPhotoFor(suggestion) && !suggestion.currentFrom) return "look";
  const counts = perNetwork(suggestion);
  const sure = suggestion.candidates.every((c) => c.score >= safeScore && counts.get(c.person.network) === 1);
  return sure && hasChoice(pick) && photoIsClear(suggestion, pick, preferred) ? "safe" : "look";
}
