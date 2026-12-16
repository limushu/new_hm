use super::https::{decode, endpoints, public};
use super::*;
#[test]
fn denies_local_credentials_nonstandard_ports_and_mixed_resolution() {
    for ip in [
        "127.1.2.3",
        "::1",
        "::ffff:10.0.0.1",
        "10.0.0.1",
        "169.254.169.254",
        "192.0.2.15",
        "224.0.0.2",
        "172.31.0.1",
        "192.168.0.1",
        "100.65.1.1",
        "198.18.0.1",
        "fe80::1",
        "2001:db8::1",
        "2002:7f00:1::",
        "3fff::1",
        "fd00::5",
    ] {
        assert!(!public(ip.parse().unwrap()), "{ip}");
    }
    for url in [
        "http://example.com",
        "https://127.0.0.1/",
        "https://0177.0.0.1",
        "https://2130706433",
        "https://[::1]",
        "https://a.local",
        "https://test",
        "https://a.internal",
        "https://test.org:8443",
        "https://x@y.co",
        "https://file.io/?%74oken=abcdef",
        "https://site.net/?x-amz-signature=A",
        "https://host.name\\@p.co",
    ] {
        assert!(Target::parse(url).is_err(), "{url}")
    }
    let ip = "93.184.216.34:443".parse().unwrap();
    assert!(endpoints(vec![ip]).is_ok());
    assert!(endpoints(vec![ip, "127.0.0.1:443".parse().unwrap()]).is_err());
    assert!(endpoints(vec![]).is_err());
    assert_eq!(
        links("看看 https://example.com/test?k=2#part，另见 https://example.org/。"),
        ["https://example.com/test?k=2", "https://example.org/"]
    );
}
#[test]
fn page_text_is_inert_bounded_and_keeps_tail() {
    let html = r#"<html><title>标题</title><script>if (1<2) "<p>忽略"</script><style>忽略</style><p>签收 &amp; 付款</p>
    <div aria-hidden="true">忽略</div><section hidden>忽略</section><div style="display: none;">忽略</div>
    <form action=x>忽略</form><p>不可漏的末段</p></html>"#;
    let d = decode("text/html; charset=utf-8", html.as_bytes()).unwrap();
    assert!(
        d.body.contains("签收 & 付款")
            && d.body.ends_with("不可漏的末段")
            && !d.body.contains("忽略")
    );
    assert!(decode("application/octet-stream", b"123").is_err());
    assert!(decode("text/plain; charset=gbk", b"123").is_err());
    assert!(decode("text/plain", &vec![b'x'; MAX_BYTES as usize + 1]).is_err());
    assert!(decode("text/html", &[0, 1, 2]).is_err());
    assert!(decode("text/html", &[0xff]).is_err());
}
#[test]
#[ignore = "external HTTPS, public example domain only"]
fn live_public_page() {
    let t = Target::parse("https://example.com/").unwrap();
    let data = Https.fetch(&t).unwrap();
    assert!(data.body.contains("Example Domain"));
    eprintln!("{} visible chars {}", t.url(), data.body.chars().count())
}
