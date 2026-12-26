ALTER TABLE business_usage_record
  DROP CHECK business_usage_record_chk_1,
  ADD CONSTRAINT business_usage_record_source_chk
    CHECK (source IN ('model_call','compaction','memory','title','embedding','rerank','decision','asr','other'));
