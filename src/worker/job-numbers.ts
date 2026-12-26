import { FIRST_OWN_NUMBER } from "../domain/job-number";

/** Whether the business has switched from Bigin to the app, and is still there. */
export const SWITCHED = "EXISTS (SELECT 1 FROM bigin_switch WHERE business_id = :business AND switched_at IS NOT NULL AND went_back_at IS NULL)";

/** The highest number in Bigin: what the last copies met there, or what a job from there has. A number of a deleted job is never given out again (ADR 0031). */
export const HIGHEST_IN_BIGIN = `MAX(COALESCE((SELECT MAX(highest) FROM deleted_jobs WHERE business_id = :business), 0), COALESCE((SELECT MAX(number) FROM job WHERE business_id = :business AND number < ${FIRST_OWN_NUMBER}), 0), COALESCE((SELECT highest FROM bigin_switch WHERE business_id = :business), 0))`;

/**
 * The number of the next Job made here. Until the switch Bigin still gives out its own, so the ones made here start far above those.
 * After it they carry on from the highest one in Bigin (ADR 0030).
 */
export const NEXT_NUMBER = `(SELECT CASE WHEN ${SWITCHED} THEN ${HIGHEST_IN_BIGIN} + 1
  ELSE MAX(COALESCE((SELECT MAX(number) FROM job WHERE business_id = :business AND number >= ${FIRST_OWN_NUMBER}), ${FIRST_OWN_NUMBER - 1}), COALESCE((SELECT MAX(highest_own) FROM deleted_jobs WHERE business_id = :business), 0)) + 1 END)`;
