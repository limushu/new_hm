//! Crossref works search. A record is a timestamped bibliographic snapshot,
//! never permission to fetch its DOI landing page or a publisher's full text.
use super::*;
use hm_runtime::platform::DriverError;
use reqwest::{blocking::Client, redirect::Policy as Redirect};
use std::{io::Read, time::Duration};
const ENDPOINT: &str = "https://api.crossref.org/works";
const MAX: u64 = 2 * 1024 * 1024;
pub struct Crossref;
fn missing() -> DriverError {
    err("agent_source_unavailable")
}
fn clean(s: &str, n: usize) -> String {
    let text = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if !safe_text(&text) {
        return String::new();
    }
    let mut value: String = text.chars().take(n).collect();
    if value.len() < text.len() {
        value.push('…')
    }
    value
}
fn item(row: &Value, time: &str) -> Option<Hit> {
    let doi = row["DOI"].as_str()?;
    if doi.len() > 180
        || !doi.starts_with("10.")
        || !doi.contains('/')
        || !doi
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._;()/+:".contains(&c))
    {
        return None;
    }
    let title = clean(row["title"][0].as_str()?, 140);
    if title.is_empty() {
        return None;
    }
    let caption = format!("{title} · https://doi.org/{doi}");
    let mut text = format!("Crossref 书目元数据，检索时间 {time}。未读取论文全文。\n{caption}");
    let authors = row["author"]
        .as_array()
        .into_iter()
        .flatten()
        .take(8)
        .filter_map(|p| {
            let name = clean(
                &format!(
                    "{} {}",
                    p["given"].as_str().unwrap_or(""),
                    p["family"].as_str().or(p["name"].as_str()).unwrap_or("")
                ),
                70,
            );
            (!name.is_empty()).then_some(name)
        })
        .collect::<Vec<_>>();
    if !authors.is_empty() {
        text.push_str(&format!("\n署名（至多八项） {}", authors.join("、")))
    }
    if let Some(source) = row["container-title"][0].as_str() {
        text.push_str(&format!("\n来源 {}", clean(source, 160)))
    }
    if let Some(y) = row["published"]["date-parts"][0][0].as_u64() {
        text.push_str(&format!("\n出版年份 {y}"))
    }
    if let Some(data) = row["abstract"].as_str() {
        if let Ok(excerpt) = super::web::plain_html(data) {
            text.push_str(&format!("\n登记摘要 {}", clean(&excerpt, 1800)));
        }
    }
    let version = format!("{:x}", Sha256::digest(&text));
    Some(Hit {
        title: caption,
        version,
        readable: true,
        locator: json!({"snapshot":text}),
    })
}
fn parse_records(v: &Value) -> DriverResult<Results> {
    if v["status"] != "ok" || v["message-type"] != "work-list" {
        return Err(missing());
    }
    let items = v["message"]["items"].as_array().ok_or_else(missing)?;
    let time = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let hits = items
        .iter()
        .take(10)
        .filter_map(|row| item(row, &time))
        .collect::<Vec<_>>();
    Ok(Results {
        local_scope: None,
        incomplete: v["message"]["total-results"].as_u64().unwrap_or_default() > items.len() as u64
            || items.len() > 10,
        skipped: items.len().min(10) - hits.len(),
        hits,
    })
}
impl SourceDriver for Crossref {
    fn description(&self) -> Description {
        Description{
        id:"source.crossref",name:"Crossref 文献检索",query_required:true,
        guidance:"查公开论文题名、出版信息和已登记摘要。结果是书目记录，不能当作全文或法律依据",
        search_notice:"将此检索词发送至 api.crossref.org，仅检索公开文献元数据。请去除案件标识、姓名和私密信息。结果需另行选择。",
        read_notice:"预览上次检索获得的书目和登记摘要。本机校验版本，不访问出版商或下载原文。"
    }
    }
    fn public_search(&self) -> bool {
        true
    }
    fn search(&self, query: &str) -> DriverResult<Option<Results>> {
        let response = Client::builder()
            .timeout(Duration::from_secs(18))
            .connect_timeout(Duration::from_secs(8))
            .user_agent("Anjian/1.0 (https://github.com/limushu/new_hm)")
            .redirect(Redirect::none())
            .build()
            .map_err(|_| missing())?
            .get(ENDPOINT)
            .query(&[
                ("query.bibliographic", query),
                ("rows", "10"),
                (
                    "select",
                    "DOI,title,published,author,container-title,abstract",
                ),
            ])
            .send()
            .map_err(|_| missing())?;
        if !response.status().is_success() {
            return Err(missing());
        }
        let mut raw = vec![];
        response
            .take(MAX + 1)
            .read_to_end(&mut raw)
            .map_err(|_| missing())?;
        if raw.len() as u64 > MAX {
            return Err(err("agent_source_budget"));
        }
        parse_records(&serde_json::from_slice(&raw).map_err(|_| missing())?).map(Some)
    }
    fn read(&self, locator: &Value, version: &str) -> DriverResult<String> {
        let text = locator["snapshot"].as_str().ok_or_else(missing)?;
        if format!("{:x}", Sha256::digest(text)) != version {
            return Err(err("agent_source_changed"));
        }
        Ok(text.to_owned())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snapshot_omits_links_and_rejects_tampering() {
        let r=parse_records(&json!({"status":"ok","message-type":"work-list","message":{"total-results":20,"items":[
            {"DOI":"10.1234/p","title":["证据规则"],"author":[{"family":"Author"}],"abstract":"<p>核验 &amp; 说明<script>不要执行</script>末句</p>","URL":"http://localhost/no"},
            {"DOI":"not a doi","title":["重复记录"]}]}})).unwrap();
        assert_eq!(r.skipped, 1);
        assert!(r.incomplete);
        let h = &r.hits[0];
        let t = Crossref.read(&h.locator, &h.version).unwrap();
        assert!(
            t.contains("https://doi.org/10.1234/p")
                && t.contains("核验 & 说明")
                && t.contains("末句")
                && !t.contains("localhost")
                && !t.contains("不要执行")
        );
        assert!(Crossref
            .read(&json!({"snapshot":"篡改"}), &h.version)
            .is_err());
    }
    #[test]
    #[ignore = "external public bibliography, no account or case data"]
    fn live_public_crossref() {
        let all = Crossref.search("open access metadata").unwrap().unwrap();
        let top = all.hits.first().unwrap();
        let snapshot = Crossref.read(&top.locator, &top.version).unwrap();
        assert!(snapshot.contains("doi.org/"));
        eprintln!(
            "{} validated records. First {} bytes",
            all.hits.len(),
            snapshot.len()
        )
    }
}
