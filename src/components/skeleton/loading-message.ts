import { LOADING_MESSAGE } from "./constants/loading";

/** Appended to a repeated message; a no-break space is not read aloud. */
const REPEAT_MARK = " ";

/**
 * VoiceOver skips a live-region message identical to the previous one, even from a new region.
 * A trailing no-break space makes a repeated message differ from the last one.
 */
export function nextLoadingMessage(last: string, message: string = LOADING_MESSAGE): string {
  return message === last ? `${message}${REPEAT_MARK}` : message;
}
