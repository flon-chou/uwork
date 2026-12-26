ALTER TABLE system_model_defaults
  ADD COLUMN decision_model_id VARCHAR(96) NOT NULL DEFAULT '' AFTER rerank_model_id;
