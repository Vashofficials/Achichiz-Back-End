-- 0008_defer_default_address_trigger.sql
--
-- Customers could not move their default address (ACH-P2-017, QA 2026-12-11).
--
-- `trg_ensure_default_address` ("every customer with addresses has one default")
-- was a plain AFTER ROW trigger. The service hands the flag over in the only
-- order the partial unique index `uq_one_default_address_per_customer` allows:
-- clear the incumbent, then set the new holder. But the trigger fired after the
-- FIRST statement, saw no default, and promoted the oldest address straight
-- back — so the second statement hit 23505 and the API answered 500 for:
--   * POST  /v1/account/addresses/{id}/default
--   * PATCH /v1/account/addresses/{id}       with isDefault: true
--   * POST  /v1/account/addresses            with isDefault: true, when a default exists
--
-- The invariant is "at least one default at COMMIT", so the trigger becomes a
-- constraint trigger deferred to commit. The function is unchanged; it simply
-- runs once the transaction's statements are done, when the hand-over is
-- complete and the EXISTS check is a no-op. Deleting the default still promotes
-- the oldest surviving address, at commit.

DROP TRIGGER IF EXISTS trg_ensure_default_address ON addresses;

CREATE CONSTRAINT TRIGGER trg_ensure_default_address
AFTER INSERT OR UPDATE OF is_default, deleted_at OR DELETE ON addresses
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION ensure_default_address();
