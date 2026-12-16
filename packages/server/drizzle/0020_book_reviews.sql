CREATE TABLE book_reviews (
  book_id text PRIMARY KEY NOT NULL REFERENCES system_books(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  excluded text NOT NULL,
  opened text,
  chapter text
);
--> statement-breakpoint
-- Исходные разделы нужны только с первой правки текста до публикации или сброса.
CREATE TABLE book_originals (
  book_id text NOT NULL REFERENCES book_reviews(book_id) ON DELETE CASCADE,
  id text NOT NULL,
  position integer NOT NULL,
  path text NOT NULL,
  page integer,
  text text NOT NULL,
  PRIMARY KEY (book_id, id)
);
