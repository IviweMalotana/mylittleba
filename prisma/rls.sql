-- Row-level security for Baton's tenant tables.
--
-- DO NOT APPLY until the tenant transaction layer is live: every query on a
-- table below must run inside a transaction that has executed
--   SELECT set_config('app.company_id', '<company id>', true);
-- Without that setting these policies return no rows (default deny), which is
-- the safe failure mode but would look like data loss if applied early.
--
-- Prisma maps model names to quoted identifiers, so "Request"."companyId" is
-- the column name. FORCE makes the policies apply to the table owner too.
--
-- Child tables without a companyId (Brd, Plan, DeliveryTask, Ticket, AgentRun,
-- PullRequestRef, Build, Check, UatRun, AcceptanceRun, BugFixRun,
-- RegressionRun, CodeReview, ReleaseNote, DiagramVersion, StoryVersion, ...)
-- need EXISTS policies against their parent. They are deliberately not enabled
-- here: a policy that is missing on a child table would still leak through the
-- parent, so the cutover must cover the full graph.

BEGIN;

DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY[
    'KnowledgeItem',
    'JiraConnection',
    'Project',
    'Release',
    'Repo',
    'Membership',
    'Request',
    'StakeholderLink',
    'CompanyAsset',
    'RequirementDoc',
    'Job',
    'AuditEvent',
    'Diagram',
    'Prototype',
    'Story',
    'ValidationRun',
    'ValidationEvidence',
    'RequestArtefact',
    'Defect',
    'PromptRun',
    'AiUsage',
    'BaselineRun',
    'BaselineProfile',
    'FigmaConnection',
    'DesignVersion',
    'DesignProposal'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'DROP POLICY IF EXISTS tenant_isolation ON %I',
      tbl
    );
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I '
      'USING ("companyId" IS NOT NULL AND "companyId" = current_setting(''app.company_id'', true)) '
      'WITH CHECK ("companyId" IS NOT NULL AND "companyId" = current_setting(''app.company_id'', true))',
      tbl
    );
  END LOOP;
END $$;

-- Company is keyed by id, not companyId.
ALTER TABLE "Company" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Company" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Company";
CREATE POLICY tenant_isolation ON "Company"
  USING ("id" = current_setting('app.company_id', true))
  WITH CHECK ("id" = current_setting('app.company_id', true));

COMMIT;
