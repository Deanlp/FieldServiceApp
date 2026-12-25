/** SQL that several routes share. Imports nothing, so that any of them can use it. */

/** Who goes on visit `v`, with `app_user u`. Whoever Bigin says goes there may have no login here: then only their name is known. */
export const TECHNICIAN_NAME = "COALESCE((SELECT technician_name FROM visit_bigin WHERE visit_id = v.id), u.name)";
