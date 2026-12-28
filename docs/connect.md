# Connect your tools

Snow signs in to each service with a token that you create. Tokens are kept in your computer's own keychain, never in a file. To add one, open **Settings**, then **Jira and other tools** in Snow, and press the service's **Connect** button.

At work, your Slack or Atlassian admin may need to approve the app or the token.

## Claude or ChatGPT

Snow uses the command line tool of the AI you choose, so your subscription covers what you ask it to do.

- **Claude:** install [Claude Code](https://code.claude.com/docs/en/setup), then press **Sign in to Claude Code** in Snow.
- **ChatGPT:** install [Codex](https://developers.openai.com/codex/cli), then press **Sign in to Codex** in Snow.

On Windows, use the tool's own installer. Snow does not start the version that npm installs there.

You can use an API key instead. It is billed separately from your subscription.

## Slack

1. Open [your Slack apps](https://api.slack.com/apps), press **Create New App** and choose to create it from a manifest.
2. Choose your workspace, then paste this:

   ```yaml
   display_information:
     name: Snow
   oauth_config:
     scopes:
       user:
         - search:read
         - users:read
         - chat:write
         - im:read
         - im:history
         - mpim:read
         - mpim:history
         - channels:history
         - groups:history
   ```

3. Create the app, then install it to your workspace.
4. Open **OAuth & Permissions**, copy the **User OAuth Token** (it starts with `xoxp-`) and paste it in Snow.

Replies that you send from Snow are posted as you.

## Jira

1. Open [your Atlassian API tokens](https://id.atlassian.com/manage-profile/security/api-tokens) and press **Create API token**.
2. In Snow, enter your Jira address (such as `https://your-team.atlassian.net`), the email of the Atlassian account that made the token, and the token.

If you prefer **Create API token with scopes**, choose **Jira** and select `read:jira-user`, `read:jira-work` and `write:jira-work`. A token made for Bitbucket does not work for Jira.

Snow works with Jira Cloud. Atlassian tokens last one year at most.

## Bitbucket

1. On the same [API tokens page](https://id.atlassian.com/manage-profile/security/api-tokens), press **Create API token with scopes** and choose **Bitbucket**.
2. Select these scopes:
   - `read:user:bitbucket`
   - `read:repository:bitbucket`
   - `read:pullrequest:bitbucket`
   - `write:pullrequest:bitbucket`
   - `read:workspace:bitbucket`, to find reviews in repositories that you have not added
3. In Snow, enter your Atlassian email and the token.

## GitHub

1. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) for the repositories you want.
2. Give it these repository permissions:
   - **Pull requests:** read and write
   - **Commit statuses:** read
   - **Checks:** read, if GitHub lists it
3. Paste the token in Snow.

If GitHub does not list **Checks**, Snow may not see GitHub Actions results in private repositories. A [classic token](https://github.com/settings/tokens/new) with the `repo` scope shows them, but it reaches every repository you can open.

Snow also uses these permissions to comment on, approve and request changes to pull requests, when you press those buttons or set auto review to do it.

## Repositories

Press **Add a repository** and choose a folder on your computer that is a git clone. Snow puts worktrees in a folder beside it: tickets for `payments-api` go in `payments-api-worktrees`. Pushing uses your own git sign-in, not these tokens.
