-- How often the AI service read a pasted message on the last day that it did (#51). It holds nothing of the message.
CREATE TABLE job_reader_use (
  business_id TEXT NOT NULL PRIMARY KEY REFERENCES business(id),
  day TEXT NOT NULL,
  uses INTEGER NOT NULL
);
