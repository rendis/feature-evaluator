ALTER TABLE external_apis
    ADD COLUMN expression_variables JSONB NOT NULL DEFAULT '[]'::jsonb;
