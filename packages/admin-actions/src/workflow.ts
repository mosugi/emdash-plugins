/** 利用者のリポジトリに置くワークフロー。共通ワークフローを、コミットで固定して呼び出す。 */
import type { Repository } from "./github.ts";

const WORKFLOW = "mosugi/emdash-plugins/.github/workflows/admin-actions.yml";
/** 共通ワークフローを変えたら、そのコミットに直す。 */
export const WORKFLOW_COMMIT = "2ea3fb26aeb158a2d66a1e766438f259d8dda2ef";
export const WORKFLOW_FILE = ".github/workflows/admin-actions.yml";

export const callerWorkflow = (appSlug: string): string => `# EmDash の管理画面「依頼」から頼まれた変更をする。
name: 管理画面からの依頼
on:
  issues:
    types: [opened]
  issue_comment:
    types: [created]
permissions: {}
jobs:
  request:
    uses: ${WORKFLOW}@${WORKFLOW_COMMIT}
    permissions:
      contents: write
      issues: write
      pull-requests: write
      checks: read
    with:
      app: ${appSlug}
    secrets:
      claude_code_oauth_token: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
      anthropic_api_key: \${{ secrets.ANTHROPIC_API_KEY }}
`;

/** 内容の入った新規ファイルの画面。 */
export function newFileUrl({ name, branch }: Repository, content: string): string {
	return `https://github.com/${name}/new/${branch}?${new URLSearchParams({ filename: WORKFLOW_FILE, value: content })}`;
}
