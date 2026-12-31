-- document_number_series: 'lead'
--
-- Contact and bulk-order enquiries take their reference (LD-00001) from this table, but
-- 'lead' was never one of the allowed values. The insert failed, the whole enquiry was
-- rolled back, and the website answered every submission with an error.
--
-- WIDENED, never replaced: all fourteen existing values are carried through.

ALTER TABLE document_number_series DROP CONSTRAINT IF EXISTS document_number_series_doc_type_check;
ALTER TABLE document_number_series ADD CONSTRAINT document_number_series_doc_type_check
  CHECK (doc_type IN (
    'order','invoice','credit_note','refund','return','exchange',
    'purchase_order','goods_receipt','stock_transfer','quotation',
    -- 0003
    'purchase_return','stock_count','production',
    -- 0004
    'campaign',
    -- 0011
    'lead'
  ));
