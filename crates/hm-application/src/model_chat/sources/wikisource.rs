//! One fixed public collection. Search terms and the subsequent revision are
//! independently approved. Never follow redirects, fetch arbitrary hosts or
//! reuse a model transport's credentials.
use super::*;
use hm_runtime::platform::DriverError;
use reqwest::{blocking::Client, redirect::Policy as Redirect};
use std::{io::Read, time::Duration};
const ENDPOINT: &str = "https://zh.wikisource.org/w/api.php";
const RESULT_LIMIT: u64 = 4 * 1024 * 1024;
const SEARCH_LIMIT: usize = 10;
pub struct Wikisource;
fn unavailable() -> DriverError {
    err("agent_source_unavailable")
}
fn request(args: &[(&str, &str)]) -> DriverResult<Value> {
    let response = Client::builder()
        .user_agent("Anjian/1.0 (https://github.com/limushu/new_hm)")
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(10))
        .redirect(Redirect::none())
        .build()
        .map_err(|_| unavailable())?
        .get(ENDPOINT)
        .query(&[
            ("action", "query"),
            ("format", "json"),
            ("formatversion", "2"),
        ])
        .query(args)
        .send()
        .map_err(|_| unavailable())?;
    if !response.status().is_success() {
        return Err(unavailable());
    }
    let mut data = Vec::new();
    response
        .take(RESULT_LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(|_| unavailable())?;
    if data.len() as u64 > RESULT_LIMIT {
        return Err(err("agent_source_budget"));
    }
    let v: Value = serde_json::from_slice(&data).map_err(|_| unavailable())?;
    if v.get("error").is_some() || v.get("warnings").is_some() {
        return Err(unavailable());
    }
    Ok(v)
}
fn pages(v: &Value) -> DriverResult<Results> {
    let mut hits = vec![];
    let mut skipped = 0;
    let mut list = match v.pointer("/query/pages").and_then(Value::as_array) {
        Some(entries) => entries.iter().collect::<Vec<_>>(),
        None if v["batchcomplete"] == true && v.get("query").is_none() => vec![],
        _ => return Err(unavailable()),
    };
    list.sort_by_key(|page| page["index"].as_u64());
    for p in list {
        let (Some(title), Some(id), Some(version)) = (
            p["title"].as_str(),
            p["pageid"].as_u64(),
            p["lastrevid"].as_u64(),
        ) else {
            skipped += 1;
            continue;
        };
        if p["ns"] != 0
            || id == 0
            || version == 0
            || p["contentmodel"] != "wikitext"
            || !safe_text(title)
        {
            skipped += 1;
            continue;
        }
        hits.push(Hit {
            title: format!("{title} · https://zh.wikisource.org/w/index.php?oldid={version}"),
            version: version.to_string(),
            locator: json!({"id":id}),
            readable: true,
        });
    }
    Ok(Results {
        local_scope: None,
        hits,
        incomplete: v.get("continue").is_some(),
        skipped,
    })
}
fn body(v: &Value, id: u64, version: u64) -> DriverResult<String> {
    let p = &v["query"]["pages"][0];
    let r = &p["revisions"][0];
    if p["pageid"] != id
        || p["ns"] != 0
        || r["revid"] != version
        || r["slots"]["main"]["contentmodel"] != "wikitext"
    {
        return Err(err("agent_source_changed"));
    }
    r["slots"]["main"]["content"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(unavailable)
}
impl SourceDriver for Wikisource {
    fn public_search(&self) -> bool {
        true
    }
    fn description(&self) -> Description {
        Description {
            id: "source.wikisource",
            name: "中文维基文库",
            guidance: "用户要求公开资料检索时可查此文库。仅用公开主题词，禁传案情、个人信息和全文。维基原文需另核官方出处，检索仅限此文库",
            search_notice: "仅将显示的查询词发送到 zh.wikisource.org。公开文库并非权威法律数据库。请检查查询词中没有个案信息。返回后再选择提供给模型的条目。",
            read_notice: "向 zh.wikisource.org 请求所选版本。先在本机预览原始维基文本，只有你勾选的内容才会交给模型。",
            query_required: true,
        }
    }
    fn search(&self, query: &str) -> DriverResult<Option<Results>> {
        let v = request(&[
            ("generator", "search"),
            ("gsrsearch", query),
            ("gsrlimit", &SEARCH_LIMIT.to_string()),
            ("gsrnamespace", "0"),
            ("prop", "info"),
        ])?;
        pages(&v).map(Some)
    }
    fn read(&self, locator: &Value, version: &str) -> DriverResult<String> {
        let id = locator["id"]
            .as_u64()
            .filter(|v| *v > 0)
            .ok_or_else(unavailable)?;
        let rev = version
            .parse::<u64>()
            .ok()
            .filter(|v| *v > 0)
            .ok_or_else(unavailable)?;
        let v = request(&[
            ("revids", &rev.to_string()),
            ("prop", "revisions"),
            ("rvprop", "ids|content|contentmodel"),
            ("rvslots", "main"),
        ])?;
        body(&v, id, rev)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_revision_matching_only() {
        let v = json!({"query":{"pages":[{"pageid":3,"ns":0,"revisions":[{"revid":5,"slots":{"main":{"contentmodel":"wikitext","content":"末页"}}}]}]}});
        assert_eq!(body(&v, 3, 5).unwrap(), "末页");
        assert!(body(&v, 2, 5).is_err());
        assert!(body(&v, 3, 6).is_err());
        assert!(pages(&json!({"error":"denied"})).is_err());
        assert!(pages(&json!({"batchcomplete":true}))
            .unwrap()
            .hits
            .is_empty());
    }
    #[test]
    #[ignore = "explicit public network smoke test only"]
    fn public_collection_returns_a_pinned_revision() {
        let results = Wikisource.search("民法典").unwrap().unwrap();
        let first = results.hits.first().unwrap();
        assert!(first
            .title
            .contains("https://zh.wikisource.org/w/index.php?oldid="));
        let content = Wikisource.read(&first.locator, &first.version).unwrap();
        assert!(!content.is_empty());
        eprintln!("{} · {} chars", first.title, content.chars().count());
    }
}
