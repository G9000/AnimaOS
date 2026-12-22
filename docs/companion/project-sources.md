# Connected project sources

## Share selected account content with a project

Open **Projects → Sources → Add connected source**. Choose a file or mail conversation from a connected account, review its account and coverage, then confirm sharing with the project's members. The account must belong to a current member agent and have account search enabled. Drive and Microsoft files must also be selected in that account's connection settings.

The project receives read-only access to the selected content for knowledge search and new project chats. Each agent keeps its own account connection, tools and private memory. Sharing a document does not give other agents the account's credentials or access to its other files.

The Sources panel shows indexing state, coverage, omissions and the last index time. Use **Refresh index** to check for source changes. Search results open a citation with a verified passage and source information. **Unlink** removes the source from the project. Removed membership, account access, selected-file scope or search enrollment invalidates the old source grant and citations; sharing again requires a fresh selection.

Connected content is bounded. A selected file can supply up to 2 MiB of input and 1 MiB of extracted text in supported formats. Mail conversations include at most 25 messages and 1 MiB of text, with attachments omitted. IMAP currently supplies only the selected retained message and is labelled partial. Unsupported content, provider failures, pagination limits and omissions appear as partial or unavailable coverage.

## Search by meaning and exact terms

Enter a question in **Search project knowledge**, such as "How can we back out?" Meaning search can retrieve a termination clause without the same words. Exact phrases, codenames, and numeric identifiers retain keyword priority. Open the citation to review the selected passage and its current source.

**Meaning and keyword search** means a loaded local learned model participated. **Keyword search only** means meaning search did not participate. A missing, busy, or loading local model leaves keyword search available. A remote or hashed memory provider does not enable project meaning search.

Meaning search processes selected project text locally with the loaded FastEmbed model. Existing remote memory settings do not authorize sending these documents to an embedding provider. Selected account content still uses the project's existing read-only account grant.

Meaning coverage is separate from document indexing coverage. Each search prepares a bounded batch, so later searches can add meaning coverage. The result shows incomplete coverage and omissions. Reloading the local model starts a fresh derived meaning index. Empty results do not establish that information is absent from the source documents.
