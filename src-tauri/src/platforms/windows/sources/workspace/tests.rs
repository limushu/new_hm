use super::*;
fn file(name: &str) -> Relative {
    Relative::parse(name, false).unwrap()
}
fn folder() -> Relative {
    Relative::parse("", true).unwrap()
}
fn prepare() -> (tempfile::TempDir, Directory) {
    let d = tempfile::tempdir().unwrap();
    let protected = d.path().join("内部");
    let work = d.path().join("工作目录");
    fs::create_dir_all(&protected).unwrap();
    fs::create_dir_all(work.join("第二层")).unwrap();
    let f = Directory::new(work, &protected).unwrap();
    (d, f)
}
#[test]
fn real_files_exclusive_update_unicode_move_delete_and_recreate() {
    let (_temp, f) = prepare();
    let one = file("甲.txt");
    let two = file("第二层/证据说明.md");
    let old = "文书第一段\r\n旧尾段\n".as_bytes();
    let new = "新末段".as_bytes();
    let create = || {
        f.commit(Mutation {
            path: &one,
            destination: None,
            before: None,
            after: Some(old),
        })
    };
    create().unwrap();
    assert!(create().is_err());
    assert_eq!(f.read(&one).unwrap().as_deref(), Some(old));
    assert_eq!(f.list(&folder()).unwrap().entries.len(), 2);
    let apply = || {
        f.commit(Mutation {
            path: &one,
            destination: None,
            before: Some(old),
            after: Some(new),
        })
    };
    let lock = OpenOptions::new()
        .write(true)
        .open(f.path.join(one.as_str()))
        .unwrap();
    assert!(apply().is_err());
    drop(lock);
    apply().unwrap();
    assert!(apply().is_err());
    fs::write(f.path.join(two.as_str()), "目标已有内容").unwrap();
    let mv = || {
        f.commit(Mutation {
            path: &one,
            destination: Some(&two),
            before: Some(new),
            after: Some(new),
        })
    };
    assert!(mv().is_err());
    assert_eq!(
        fs::read_to_string(f.path.join(two.as_str())).unwrap(),
        "目标已有内容"
    );
    fs::remove_file(f.path.join(two.as_str())).unwrap();
    mv().unwrap();
    assert_eq!(f.read(&two).unwrap().as_deref(), Some(new));
    assert_eq!(f.read(&one).unwrap(), None);
    f.commit(Mutation {
        path: &two,
        destination: None,
        before: Some(new),
        after: None,
    })
    .unwrap();
    assert_eq!(f.read(&two).unwrap(), None);
    create().unwrap();
}
#[test]
fn changed_mount_protected_storage_links_and_sibling_are_denied() {
    let (d, f) = prepare();
    let protected = d.path().join("内部");
    assert!(Directory::new(protected.clone(), &protected).is_err());
    let parent = Directory::new(d.path().to_owned(), &protected).unwrap();
    assert!(parent.read(&file("内部/笔记.txt")).is_err());
    let outside = d.path().join("外部.txt");
    fs::write(&outside, b"test").unwrap();
    fs::hard_link(&outside, f.path.join("循环.txt")).unwrap();
    let hard = file("循环.txt");
    assert!(f.read(&hard).is_err());
    assert!(f
        .commit(Mutation {
            path: &hard,
            destination: None,
            before: Some(b"test"),
            after: None
        })
        .is_err());
    if std::os::windows::fs::symlink_dir(d.path(), f.path.join("链接")).is_ok() {
        assert!(f.read(&file("链接/外部.txt")).is_err())
    }
    assert_eq!(f.list(&folder()).unwrap().entries.len(), 1);
    fs::rename(&f.path, d.path().join("原文件夹")).unwrap();
    fs::create_dir(&f.path).unwrap();
    assert!(f.list(&folder()).is_err());
    assert_eq!(fs::read(&outside).unwrap(), b"test");
}
