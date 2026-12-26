-- To-dos for one person, and jobs that are assigned to a person without a visit (#49).
CREATE TABLE todo (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  what TEXT NOT NULL,
  for_user TEXT NOT NULL,
  due TEXT,                                -- a day, or null for no hurry
  job_id TEXT,                             -- while it is open, a technician can open this job
  made_by TEXT NOT NULL,
  made_at INTEGER NOT NULL,
  done_by TEXT,
  done_at INTEGER,
  CHECK ((done_at IS NULL) = (done_by IS NULL)),
  FOREIGN KEY (business_id, for_user) REFERENCES app_user(business_id, id),
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id),
  FOREIGN KEY (business_id, made_by) REFERENCES app_user(business_id, id),
  FOREIGN KEY (business_id, done_by) REFERENCES app_user(business_id, id)
);
CREATE INDEX todo_by_person ON todo (for_user, done_at);
CREATE INDEX todo_by_job ON todo (job_id) WHERE job_id IS NOT NULL;

-- Who a job is assigned to. At most one person.
CREATE TABLE job_assigned (
  job_id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  user_id TEXT NOT NULL,
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id),
  FOREIGN KEY (business_id, user_id) REFERENCES app_user(business_id, id)
);
CREATE INDEX job_assigned_by_person ON job_assigned (user_id);
