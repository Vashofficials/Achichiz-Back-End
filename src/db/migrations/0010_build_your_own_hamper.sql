-- Build Your Own Hamper: everything the storefront builder, the cart and the
-- order need that builder_templates, builder_step_options and hamper_items did
-- not carry.
--
-- Additive only. Nothing is dropped and no existing value is overwritten: the
-- one UPDATE fills the new slot_capacity from the slot count staff already typed
-- into the box name ("Petite Ivory Rigid Gift Box (3 slots)").

-- The box ----------------------------------------------------------------------

ALTER TABLE builder_templates
  ADD COLUMN description        TEXT,
  ADD COLUMN media_id           UUID REFERENCES media_assets(id) ON DELETE SET NULL,
  -- NULL means staff have not set it yet. Such a box is never offered for sale.
  ADD COLUMN slot_capacity      INTEGER,
  ADD COLUMN position           INTEGER NOT NULL DEFAULT 0,
  -- Weight of the empty box with its filler, so the packed weight can be shown
  -- separately from the weight of the products.
  ADD COLUMN empty_weight_grams INTEGER,
  -- Optional. When set, the physical box is counted and reserved like any item.
  ADD COLUMN packaging_id       UUID REFERENCES packaging_materials(id) ON DELETE SET NULL,
  ADD COLUMN hsn_code           TEXT REFERENCES hsn_codes(code) ON DELETE RESTRICT,
  ADD CONSTRAINT builder_templates_slot_capacity_check
    CHECK (slot_capacity IS NULL OR slot_capacity BETWEEN 1 AND 50),
  ADD CONSTRAINT builder_templates_empty_weight_check
    CHECK (empty_weight_grams IS NULL OR empty_weight_grams >= 0);

UPDATE builder_templates
   SET slot_capacity = substring(name FROM '\((\d{1,2}) slots?\)')::int
 WHERE slot_capacity IS NULL
   AND substring(name FROM '\((\d{1,2}) slots?\)')::int BETWEEN 1 AND 50;

-- The things that go in it -------------------------------------------------------

ALTER TABLE hamper_items
  -- What the customer pays. cost_paise is what we pay and is never published.
  ADD COLUMN price_paise BIGINT,
  ADD COLUMN pack_size   TEXT,
  ADD COLUMN description TEXT,
  ADD COLUMN media_id    UUID REFERENCES media_assets(id) ON DELETE SET NULL,
  ADD CONSTRAINT hamper_items_price_check CHECK (price_paise IS NULL OR price_paise >= 0);

-- The label, price and weight of an option become overrides. NULL follows the
-- hamper item, product variant or packaging it points at, so one change in the
-- catalogue reaches every box that offers it.
ALTER TABLE builder_step_options
  ALTER COLUMN label DROP NOT NULL,
  ALTER COLUMN price_paise DROP NOT NULL,
  ADD COLUMN slots_used INTEGER NOT NULL DEFAULT 1,
  ADD CONSTRAINT builder_step_options_slots_used_check CHECK (slots_used BETWEEN 1 AND 50);
