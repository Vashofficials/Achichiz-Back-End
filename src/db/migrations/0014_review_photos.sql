-- Photos a customer adds to their review. Staff see them before the review is published.

CREATE TABLE review_photos (
  review_id  UUID NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  media_id   UUID NOT NULL REFERENCES media_assets(id) ON DELETE RESTRICT,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (review_id, media_id)
);
