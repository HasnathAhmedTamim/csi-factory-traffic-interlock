-- The safety trigger queries "approaches" without a schema prefix. Pin the function's
-- search_path to the schema it was created in, so it always checks its own table
-- regardless of the calling session's search_path.
ALTER FUNCTION "approaches_check_no_conflict"() SET search_path FROM CURRENT;
