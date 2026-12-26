/** SQL that several routes share. Imports nothing, so that any of them can use it. */

/** Who goes on visit `v`, with `app_user u`. Whoever Bigin says goes there may have no login here: then only their name is known. */
export const TECHNICIAN_NAME = "COALESCE((SELECT technician_name FROM visit_bigin WHERE visit_id = v.id), u.name)";

/**
 * Why a Technician may open a Job: the one place that says so (ADR 0021). `job` and `user` are what stands for their ids in the query.
 * A Visit counts for good. A Job that is assigned to them counts while it is open, and a to-do until it is ticked off.
 */
export const HAS_VISIT = (job: string, user: string) => `EXISTS (SELECT 1 FROM visit WHERE job_id = ${job} AND technician_id = ${user})`;
export const IS_ASSIGNED = (job: string, user: string) => `EXISTS (SELECT 1 FROM job_assigned a JOIN job aj ON aj.id = a.job_id WHERE a.job_id = ${job} AND a.user_id = ${user} AND aj.status != 'Closed')`;
export const HAS_TODO = (job: string, user: string) => `EXISTS (SELECT 1 FROM todo WHERE job_id = ${job} AND for_user = ${user} AND done_at IS NULL)`;
export const MAY_OPEN = (job: string, user: string) => `(${HAS_VISIT(job, user)} OR ${IS_ASSIGNED(job, user)} OR ${HAS_TODO(job, user)})`;
