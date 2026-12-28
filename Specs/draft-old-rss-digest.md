# Draft: should an old RSS digest count as a broken feed

## The question

If the digest job on the Mac stops but its web server keeps running, the fetch
works, `/health` says `rss` is `ok`, no alert is sent, and the wall shows the
same headlines for weeks. The tile prints only the time of day of `generated`,
not the date (`byos-recipes/rss/full.liquid`). Do you want to be told?

## Recommendation

Yes. When the digest's `generated` is more than 48 hours old, report the fetch
as `failed` ("digest is N days old") so the existing feed alert fires, and keep
showing the headlines. 48 hours allows one missed 17:00 run.
