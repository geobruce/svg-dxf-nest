//! sparrow (strip packing) for SVG/DXF Nest, as WebAssembly.
//!
//! `run(input, seconds, seed, clearance, preset, callback)`; input is JSON:
//!   {name, strip_height, items: [{id, demand, allowed_orientations?: [degrees] (missing: any angle), mirror?: true (the same angles),
//!    mirrored_orientations?: [degrees] (its own angles),
//!    shape: {type: 'simple_polygon', data: [[x, y], ...]}}],
//!    segments?: [[start, end], ...]   sheets one after the other in the strip, with a bar between them
//!    zones?: [[[x, y], ...], ...]     fixed shapes that stay free (only together with segments)
//!    drop?: true                      begin by giving up the last sheet in use
//!    start?: {strip_width, placed: [{id, reflected?, rotation (degrees), x, y}]}   a complete layout to start from
//!    samples?: n                      random places tried per move (50)
//!    simplify?: ratio                 how much larger an outline may get to save points (0.001 of its area)
//!    concavities?: false              do not close narrow gaps in an outline
//!    explore?: 0..1                   share of the time for exploring (0.8)}
//! The callback gets JSON texts: {type: 'candidate', report, elapsedMs, solution: {strip_width, layout: {placed_items: [{item_id,
//! transformation: {reflected?, rotation, translation}}]}}} for every better layout, at the end {type: 'finished'}.
//! `stop` (optional) is asked all the time; the run ends when it returns true.
//! A mirrored item is (x, y) -> (x, -y), then rotated, then moved.

use jagua_rs::Instant;
use jagua_rs::io::ext_repr::{ExtItem as BaseItem, ExtLayout, ExtOrientation, ExtPlacedItem, ExtRotation, ExtSPolygon, ExtShape, ExtTransformation};
use jagua_rs::io::import::Importer;
use jagua_rs::probs::spp::entities::{FixedZones, SPInstance, SPSolution};
use jagua_rs::probs::spp::io::ext_repr::{ExtItem, ExtSPInstance, ExtSPSolution};
use jagua_rs::probs::spp::io::{export, import_instance, import_solution};
use rand::{SeedableRng, rngs::Xoshiro256PlusPlus};
use serde_json::{Value, json};
use sparrow::config::{DEFAULT_SPARROW_CONFIG, ShrinkDecayStrategy};
use sparrow::consts::{DEFAULT_FAIL_DECAY_RATIO_CMPR, DEFAULT_MAX_CONSEQ_FAILS_EXPL};
use sparrow::optimizer::optimize;
use sparrow::util::listener::{ReportType, SolutionListener};
use sparrow::util::terminator::{BasicTerminator, Terminator};
use std::sync::Arc;
use std::time::Duration;
use wasm_bindgen::prelude::*;

const MAX_ITEMS: u64 = 1500;

/// Ends on time, or when the caller says it has seen enough.
struct Ender<'a> {
    timed: BasicTerminator,
    end: Instant, // the preparation counts as well
    stop: &'a dyn Fn() -> bool,
}

impl Terminator for Ender<'_> {
    fn kill(&self) -> bool {
        self.timed.kill() || Instant::now() > self.end || (self.stop)()
    }
    fn new_timeout(&mut self, timeout: Duration) {
        self.timed.new_timeout(timeout);
    }
    fn timeout_at(&self) -> Option<Instant> {
        self.timed.timeout_at()
    }
}

struct Listener<'a> {
    send: &'a mut dyn FnMut(Value),
    epoch: Instant,
}

impl SolutionListener for Listener<'_> {
    fn report(&mut self, report: ReportType, solution: &SPSolution) {
        if !matches!(report, ReportType::ExplFeas | ReportType::CmprFeas | ReportType::Final) {
            return;
        }
        (self.send)(json!({"type": "candidate", "report": format!("{report:?}"),
            "elapsedMs": self.epoch.elapsed().as_secs_f64() * 1000.0, "solution": export(solution, self.epoch)}));
    }
}

fn num(v: &Value, what: &str) -> Result<f32, String> {
    v.as_f64().filter(|x| x.is_finite()).map(|x| x as f32).ok_or_else(|| format!("{what}: not a number"))
}
fn list<'a>(v: &'a Value, what: &str) -> Result<&'a Vec<Value>, String> {
    v.as_array().ok_or_else(|| format!("{what}: not a list"))
}
fn points(v: &Value, what: &str) -> Result<Vec<(f32, f32)>, String> {
    list(v, what)?.iter().map(|p| Ok((num(&p[0], what)?, num(&p[1], what)?))).collect()
}

fn read_items(input: &Value) -> Result<Vec<ExtItem>, String> {
    list(&input["items"], "items")?.iter().map(|it| {
        let rotation = match it["allowed_orientations"].as_array() {
            Some(a) => ExtRotation::Discrete { angles: a.iter().map(|x| num(x, "angle")).collect::<Result<_, _>>()? },
            None => ExtRotation::Continuous {},
        };
        // (x becomes -x: an axis of 90 degrees; the angles are applied after it)
        let reflection_axes = if it["mirror"] == true { vec![90.0] } else { vec![] };
        Ok(ExtItem {
            base: BaseItem {
                id: it["id"].as_u64().ok_or("item without id")?,
                orientation: ExtOrientation { rotation, reflection_axes },
                shape: ExtShape::SimplePolygon(ExtSPolygon(points(&it["shape"]["data"], "shape")?)),
                min_quality: None,
            },
            demand: it["demand"].as_u64().ok_or("item without demand")?,
        })
    }).collect()
}

fn read_start(input: &Value, instance: &SPInstance) -> Result<Option<SPSolution>, String> {
    let s = &input["start"];
    if s.is_null() {
        return Ok(None);
    }
    let placed_items = list(&s["placed"], "start")?.iter().map(|p| Ok(ExtPlacedItem {
        item_id: p["id"].as_u64().ok_or("start: item without id")?,
        transformation: ExtTransformation {
            reflected: p["reflected"] == true,
            rotation: num(&p["rotation"], "start")?,
            translation: (num(&p["x"], "start")?, num(&p["y"], "start")?),
        },
    })).collect::<Result<Vec<_>, String>>()?;
    if placed_items.len() != instance.total_item_qty() {
        return Err("start: not all items are placed".into());
    }
    let ext = ExtSPSolution {
        strip_width: num(&s["strip_width"], "start")?,
        layout: ExtLayout { container_id: 0, placed_items, density: 0.0 },
        density: 0.0,
        run_time_sec: 0,
    };
    import_solution(instance, &ext).map(Some).map_err(|e| e.to_string())
}

pub fn solve(input: &str, seconds: f64, seed: u64, clearance: f32, preset: &str, send: &mut dyn FnMut(Value), stop: &dyn Fn() -> bool) -> Result<(), String> {
    let epoch = Instant::now();
    if !(seconds > 0.0 && seconds <= 3600.0) || !(clearance.is_finite() && clearance >= 0.0) {
        return Err("Invalid duration or clearance".into());
    }
    let input: Value = serde_json::from_str(input).map_err(|e| e.to_string())?;
    let ext = ExtSPInstance {
        name: "job".into(),
        min_item_separation: clearance,
        items: read_items(&input)?,
        strip_height: num(&input["strip_height"], "strip_height")?,
    };
    if ext.items.is_empty() || ext.items.iter().any(|i| i.demand == 0) || ext.items.iter().map(|i| i.demand).sum::<u64>() > MAX_ITEMS {
        return Err("Invalid demand".into());
    }

    let mut config = DEFAULT_SPARROW_CONFIG;
    config.expl_cfg.max_conseq_failed_attempts = Some(DEFAULT_MAX_CONSEQ_FAILS_EXPL);
    config.cmpr_cfg.shrink_decay = ShrinkDecayStrategy::FailureBased(DEFAULT_FAIL_DECAY_RATIO_CMPR);
    if preset == "fast" {
        config.expl_cfg.shrink_step = 0.01;
        config.expl_cfg.separator_config.iter_no_imprv_limit = 50;
        config.expl_cfg.separator_config.strike_limit = 2;
        config.cmpr_cfg.shrink_range = (0.0005, 0.0001);
        config.cmpr_cfg.separator_config.iter_no_imprv_limit = 50;
        config.cmpr_cfg.separator_config.strike_limit = 2;
    }
    let drop = input["drop"] == true;
    if drop {
        config.expl_cfg.max_conseq_failed_attempts = None; // all of the time for the one goal
    }
    let explore = input["explore"].as_f64().unwrap_or(0.8).clamp(0.0, 1.0);
    config.expl_cfg.time_limit = Duration::from_secs_f64(seconds * explore);
    config.cmpr_cfg.time_limit = Duration::from_secs_f64(seconds * (1.0 - explore));
    config.expl_cfg.separator_config.n_workers = 1;
    config.cmpr_cfg.separator_config.n_workers = 1;
    if let Some(n) = input["samples"].as_u64() {
        config.expl_cfg.separator_config.sample_config.n_container_samples = n.clamp(1, 2000) as usize;
        config.cmpr_cfg.separator_config.sample_config.n_container_samples = n.clamp(1, 2000) as usize;
    }

    if let Some(t) = input["simplify"].as_f64() {
        config.poly_simpl_tolerance = (t > 0.0).then_some(t as f32);
    }
    if input["concavities"] == false {
        config.narrow_concavity_cutoff_ratio = None;
    }
    let importer = Importer::new(config.cde_config, config.poly_simpl_tolerance, config.narrow_concavity_cutoff_ratio);
    let mut instance = import_instance(&importer, &ext).map_err(|e| e.to_string())?;
    for (item, it) in instance.items.iter_mut().zip(list(&input["items"], "items")?) {
        if let Some(a) = it["mirrored_orientations"].as_array() {
            let angles = a.iter().map(|x| num(x, "angle").map(f32::to_radians)).collect::<Result<_, _>>()?;
            Arc::get_mut(&mut item.0).ok_or("item in use")?.allow_reflected(angles).map_err(|e| e.to_string())?;
        }
    }
    if !input["segments"].is_null() {
        let zones = match input["zones"].is_null() {
            true => vec![],
            false => list(&input["zones"], "zones")?.iter().map(|z| points(z, "zone")).collect::<Result<_, _>>()?,
        };
        let strip = &mut instance.base_strip;
        let fixed = FixedZones::new(points(&input["segments"], "segments")?, zones, strip.fixed_height, strip.cde_config, strip.shape_modify_config, drop)
            .map_err(|e| e.to_string())?;
        // a strip is copied all the time, so it holds a plain reference; one small object per run stays in memory
        strip.fixed = Some(Box::leak(Box::new(fixed)));
    }
    let start = read_start(&input, &instance)?;
    let points: usize = instance.items.iter().map(|(i, _)| i.shape_cd().vertices().len()).sum();
    send(json!({"type": "prepared", "elapsedMs": epoch.elapsed().as_secs_f64() * 1000.0, "points": points}));

    let mut listener = Listener { send, epoch };
    optimize(instance, Xoshiro256PlusPlus::seed_from_u64(seed), &mut listener, &mut Ender { timed: BasicTerminator::new(), end: epoch + Duration::from_secs_f64(seconds), stop }, &config.expl_cfg, &config.cmpr_cfg, start.as_ref())
        .map_err(|e| e.to_string())?;
    (listener.send)(json!({"type": "finished"}));
    Ok(())
}

#[wasm_bindgen]
pub fn run(input: &str, seconds: f64, seed: &str, clearance: f32, preset: &str, callback: js_sys::Function, stop: Option<js_sys::Function>) -> Result<(), JsValue> {
    console_error_panic_hook::set_once();
    let seed = seed.parse::<u64>().map_err(|e| JsValue::from_str(&e.to_string()))?;
    let mut send = |v: Value| {
        callback.call1(&JsValue::NULL, &JsValue::from_str(&v.to_string())).expect("the callback must accept solver messages");
    };
    let ended = || stop.as_ref().is_some_and(|f| f.call0(&JsValue::NULL).is_ok_and(|v| v.is_truthy()));
    solve(input, seconds, seed, clearance, preset, &mut send, &ended).map_err(|e| JsValue::from_str(&e))
}
