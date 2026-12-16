//! The guest receives a single UTF-8 buffer. No WASI, imports, shared
//! instance, start function, code evaluation in the webview, or host handles.
use super::{invalid, Driver, INPUT, OUTPUT};
use crate::model_chat::err;
use hm_runtime::platform::DriverResult;
use wasmi::{
    Config, Engine, Linker, Memory, Module, Store, StoreLimits, StoreLimitsBuilder, TypedFunc,
};
use wasmparser::{Parser, Payload};

const BASE: usize = 65536;
const PAGES: u64 = 64;
const FUEL: u64 = 8_000_000;

pub struct Wasm;
struct Machine {
    store: Store<StoreLimits>,
    memory: Memory,
    transform: TypedFunc<i32, i32>,
}
fn fresh(code: &[u8]) -> DriverResult<Machine> {
    // Restrict before instantiation. Validation must never run guest code.
    for payload in Parser::new(0).parse_all(code) {
        match payload.map_err(|_| invalid())? {
            Payload::StartSection { .. } => return Err(invalid()),
            Payload::ImportSection(section) if section.count() != 0 => return Err(invalid()),
            Payload::FunctionSection(section) if section.count() > 256 => return Err(invalid()),
            Payload::TableSection(section) if section.count() > 1 => return Err(invalid()),
            Payload::MemorySection(section) => {
                if section.count() != 1 {
                    return Err(invalid());
                }
                let mem = section
                    .into_iter()
                    .next()
                    .ok_or_else(invalid)?
                    .map_err(|_| invalid())?;
                if mem.shared
                    || mem.memory64
                    || mem.initial < 2
                    || mem.initial > PAGES
                    || mem.maximum.is_some_and(|n| n > PAGES)
                    || mem.page_size_log2.is_some()
                {
                    return Err(invalid());
                }
            }
            _ => {}
        }
    }
    let mut config = Config::default();
    config.consume_fuel(true);
    let engine = Engine::new(&config);
    let module = Module::new(&engine, code).map_err(|_| invalid())?;
    if module.imports().len() != 0 {
        return Err(invalid());
    }
    let limits = StoreLimitsBuilder::new()
        .memory_size(PAGES as usize * BASE)
        .instances(1)
        .memories(1)
        .tables(1)
        .table_elements(1024)
        .trap_on_grow_failure(true)
        .build();
    let mut store = Store::new(&engine, limits);
    store.limiter(|state| state);
    store.set_fuel(FUEL).map_err(|_| invalid())?;
    let instance = Linker::new(&engine)
        .instantiate_and_start(&mut store, &module)
        .map_err(|_| invalid())?;
    let memory = instance.get_memory(&store, "memory").ok_or_else(invalid)?;
    let transform = instance
        .get_typed_func::<i32, i32>(&store, "transform")
        .map_err(|_| invalid())?;
    if memory.data_size(&store) < BASE + OUTPUT {
        return Err(invalid());
    }
    Ok(Machine {
        store,
        memory,
        transform,
    })
}
impl Driver for Wasm {
    fn validate(&self, program: &[u8]) -> DriverResult<()> {
        fresh(program).map(drop)
    }
    fn run(&self, program: &[u8], input: &str) -> DriverResult<String> {
        if input.len() > INPUT {
            return Err(err("panel_input_limit"));
        }
        let Machine {
            mut store,
            memory,
            transform,
        } = fresh(program)?;
        memory
            .write(&mut store, 0, input.as_bytes())
            .map_err(|_| invalid())?;
        let written = transform
            .call(&mut store, input.len() as i32)
            .map_err(|_| err("panel_execution_failed"))?;
        let count = usize::try_from(written)
            .ok()
            .filter(|v| *v <= OUTPUT)
            .ok_or_else(|| err("panel_output_limit"))?;
        let mut result = vec![0; count];
        memory
            .read(&store, BASE, &mut result)
            .map_err(|_| invalid())?;
        String::from_utf8(result).map_err(|_| err("panel_output_invalid"))
    }
}
