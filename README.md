# Following Review

A local browser extension for collecting an X Following list and deciding which accounts to review. Each list owner gets a separate set of preferences. A new profile starts with every account unranked. Following and unfollowing are manual actions on X.

## Try it

1. In Chrome or Brave, open the extensions manager, enable **Developer mode**, and click **Load unpacked**. Select the `extension` directory in this repository.
2. Open your own X profile’s **Following** page. Click **Following Review** in the browser toolbar, then **Show scanner**. Click **Scan from top**. The scanner saves account IDs as X adds and removes rows. You can pause and resume the scan.
3. Click **Preferences & review** in the scanner. To compare an X archive, use **Import X archive** on that extension page. Select your own unzipped `following.js` and/or `follower.js` and all numbered parts for each list. Check the username in the header because these files omit the owner. Add a keep rule for a topic or account you want to protect. Add a review rule for something you would like to see less often. The account list updates after each save and shows the phrase and field that matched.
4. Select **Review** or **Check follower** under **Show**. Open a profile to check it, or use **My decision** to keep it or flag it for review. **Use rules** clears an individual decision. **Export ranked CSV** downloads the entire result, including reasons and source positions. **Export JSON** on the review page includes archive-only rows when the archive following scope is selected.

To use an existing export, click **Review accounts** in the toolbar and **Open scan file**. When opened outside a Following page, enter the username whose preferences you want to use. The original scanner’s CSV and full JSON formats work. A JSON file must name the selected list owner. CSV files lack an owner field, so check the selected username. The original scanner’s saved profiles are also available directly on the same X origin and browser profile. Previously assigned scores are ignored.

## Guide the ranking

- **Keep** wins if both a keep rule and a review rule match. Known follower protection is optional. Follower evidence can come from a badge or an imported follower archive.
- **Check follower** can hold an otherwise reviewable account when its current relationship is unknown. An absent badge or absence from an archive supplies no negative follower evidence. After checking a profile on X, mark the checkbox on its card to record that it did not follow you at that time. A matching account then moves into Review. You can undo the check. A positive badge or archive entry takes precedence over a manual negative check. Relationship evidence can become stale.
- **Review** rules add their points once each. Higher totals appear first. Manually flagged accounts come first within their group, subject to keep rules and follower checks. Source position breaks ties.
- **My decision** is a per-owner exception tied to a numeric account ID. It survives renames. Use a rule when you want the same decision to apply to similar profiles.
- **Import rules** previews the resulting counts before you replace a profile’s settings. **Export rules** creates a portable JSON file containing the rules and follower settings. Review decisions and captured rows stay out of that file. A literal @handle typed into a rule travels with the rule.

A preference can be written in ordinary language first. For example, “Keep neighborhood clubs. Review accounts selling weekend tickets, except reviewers.” To translate it with the editor or a writing assistant, choose the labels, phrases, exceptions, and weights. A matching rule supplies evidence for human review. Literal phrases can miss a synonym or match a quotation.

### Preferences file

```json
{
  "version": 1,
  "keepFollowers": false,
  "checkUnknown": false,
  "rules": [
    {
      "label": "Neighborhood clubs",
      "action": "keep",
      "any": ["neighborhood club", "neighbourhood club"]
    },
    {
      "label": "Weekend ticket offers",
      "action": "review",
      "weight": 3,
      "any": ["tickets", "ticket sale"],
      "all": ["weekend"],
      "except": ["we review", "sold out"]
    }
  ]
}
```

Each rule needs a unique label, an action, and at least one entry in `any` or `all`. A populated `any` requires at least one match. A populated `all` requires every phrase. A single match in `except` skips the rule. Review weights are integers from 1 to 10 and default to 1. Phrases match whole words in the bio, display name or handle, ignoring case and punctuation. Exactly prefixed @handles match the account itself. Multiword phrases must occur inside a single field. Different conditions may match different fields. Include plural or alternate forms when wanted.

## Data and permissions

The extension uses Manifest V3 with `activeTab`, `scripting`, and `storage`. Invoking the toolbar action on a supported Following page enables the scanner there. Captured facts persist in the X origin’s IndexedDB, scoped by the list owner. Clearing site data removes this cache. The review page keeps imported scan files in memory. Reopen the file after refreshing that page, or use **Refresh scan** while the connected Following tab is available.

The X-origin cache contains observations from the page and is accessible to scripts from that site. New archive files are opened only on the extension review page. Their ID lists persist in extension-origin IndexedDB separately for each owner. The review page combines these lists with captured profiles locally. If a previous version or the standalone snippet imported archives, its reference records still exist in the old X-origin cache. To remove those old copies, export any scans you want to keep before clearing the site data.

The review accepts scan files and archive batches up to 64 MiB and rules files up to 1 MiB with at most 1,000 phrases. A scan or following archive can contain up to 100,000 accounts.

Preferences and individual decisions persist in extension-local storage restricted to trusted extension contexts. Uninstalling the extension clears those settings. The extension runs locally with no backend, telemetry, external model, or API keys. Profiles opened by the user navigate to X.

The scanner waits and retries when it reaches a loading boundary. An idle bottom does not prove full coverage. Compare the unique count with your expected count or compare IDs against your own archive. The **Source #** in a file is its one-based account record number. A live snapshot orders profiles by first observation time, with account IDs breaking ties and archive-only rows last. X’s exact live list position is unavailable.

## Development

The files in `extension/` load directly as an unpacked extension. Run the dependency-free tests from the repository root with a recent Node.js version.

```sh
node --test
```

The tests use synthetic accounts. Personal scan files, preference files and account decisions belong outside this repository.
