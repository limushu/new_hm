use std::{collections::HashMap,sync::Mutex,path::Path};
#[derive(Default)]struct Backend{bytes:Mutex<HashMap<String,Vec<u8>>>,index:Mutex<Option<String>>}
impl BlobTransport for Backend{
fn chunk_size(&self)->u64{3}
fn exists(&self,_:&str,h:&str)->DriverResult<bool>{Ok(self.bytes.lock().unwrap().contains_key(h))}
fn put_chunk(&self,h:&str,p:&Path,_:u64)->DriverResult<()>{self.bytes.lock().unwrap().insert(h.into(),std::fs::read(p)?);Ok(())}
fn get_chunk(&self,h:&str,p:&Path)->DriverResult<()>{std::fs::write(p,&self.bytes.lock().unwrap()[h])?;Ok(())}
fn put_index(&self,_:&str,s:&str)->DriverResult<()>{*self.index.lock().unwrap()=Some(s.into());Ok(())}
fn get_index(&self,_:&str)->DriverResult<String>{Ok(self.index.lock().unwrap().clone().unwrap())}}
#[test]fn same_format_reassembles_and_rejects_tampered_chunk(){
let mut storage=Backend::default();let bytes=b"test-data";let h=format!("{:x}",Sha256::digest(bytes));
storage.put_blob(&h,&mut bytes.as_slice()).unwrap();let mut got=vec![];storage.get_blob(&h).unwrap().read_to_end(&mut got).unwrap();assert_eq!(got,bytes);storage.bytes.lock().unwrap().values_mut().next().unwrap()[0]^=1;assert!(storage.get_blob(&h).is_err());
}
