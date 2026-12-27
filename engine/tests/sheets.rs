//! Sheets in a row: no item over a bar, a zone or another item; fewer sheets when they fit; a given layout is kept or improved.
//! Debug assertions are on, so sparrow's own checks of its collision tracker run as well.
use serde_json::{Value, json};
use sparrow_nest::solve;

const H: f32 = 100.0;

fn runs(input: Value, seconds: f64, seed: u64, sep: f32) -> Vec<Value> {
    let mut out = vec![];
    solve(&input.to_string(), seconds, seed, sep, "standard", &mut |v| if v["type"] == "candidate" { out.push(v["solution"].clone()) }, &|| false).unwrap();
    out
}
fn sizes(input: &Value) -> Vec<(f32, f32)> {
    input["items"].as_array().unwrap().iter().map(|i| { let p = &i["shape"]["data"][2]; (p[0].as_f64().unwrap() as f32, p[1].as_f64().unwrap() as f32) }).collect()
}
/// boxes of the placed rectangles (0 and 90 degrees only)
fn boxes(input: &Value, sol: &Value) -> Vec<[f32; 4]> {
    let sz = sizes(input);
    sol["layout"]["placed_items"].as_array().unwrap().iter().map(|p| {
        let (w, h) = sz[p["item_id"].as_u64().unwrap() as usize];
        let t = &p["transformation"];
        let (a, x, y) = (t["rotation"].as_f64().unwrap().to_radians(), t["translation"][0].as_f64().unwrap(), t["translation"][1].as_f64().unwrap());
        let m = if t["reflected"] == true { -1.0 } else { 1.0 };
        let c: Vec<(f64, f64)> = [(0.0, 0.0), (w as f64, 0.0), (w as f64, h as f64), (0.0, h as f64)].iter()
            .map(|(px, py)| (px * a.cos() - m * py * a.sin() + x, px * a.sin() + m * py * a.cos() + y)).collect();
        let f = |g: fn(f64, f64) -> f64, k: usize, s: f64| c.iter().map(|q| if k == 0 { q.0 } else { q.1 }).fold(s, g) as f32;
        [f(f64::min, 0, 1e9), f(f64::min, 1, 1e9), f(f64::max, 0, -1e9), f(f64::max, 1, -1e9)]
    }).collect()
}
fn check(input: &Value, sol: &Value, n: usize, sep: f32) {
    const T: f32 = 0.02;
    let b = boxes(input, sol);
    assert_eq!(b.len(), n);
    let segs: Vec<(f32, f32)> = input["segments"].as_array().unwrap().iter().map(|s| (s[0].as_f64().unwrap() as f32, s[1].as_f64().unwrap() as f32)).collect();
    let width = sol["strip_width"].as_f64().unwrap() as f32;
    let zones: Vec<[f32; 4]> = input["zones"].as_array().map(|z| z.iter().map(|p| {
        let g = |i: usize, k: usize| p[i][k].as_f64().unwrap() as f32;
        [g(0, 0), g(0, 1), g(2, 0), g(2, 1)]
    }).collect()).unwrap_or_default();
    let apart = |a: &[f32; 4], c: &[f32; 4]| a[2] + sep - T <= c[0] || c[2] + sep - T <= a[0] || a[3] + sep - T <= c[1] || c[3] + sep - T <= a[1];
    for (i, a) in b.iter().enumerate() {
        assert!(a[1] >= sep - T && a[3] <= H - sep + T, "outside in y: {a:?}");
        assert!(segs.iter().any(|(s, e)| a[0] >= s + sep - T && a[2] <= e.min(width) - sep + T), "not on one sheet: {a:?} width {width}");
        assert!(zones.iter().all(|z| apart(a, z)), "over a zone: {a:?}");
        assert!(b[i + 1..].iter().all(|c| apart(a, c)), "overlap: {a:?}");
    }
}
fn job(n: u64, w: f32, h: f32) -> Value {
    json!({"strip_height": H, "items": [{"id": 0, "demand": n, "allowed_orientations": [0, 90], "mirror": true, "shape": {"type": "simple_polygon", "data": [[0, 0], [w, 0], [w, h], [0, h]]}},
        {"id": 1, "demand": 3, "allowed_orientations": [0, 90, 180, 270], "mirrored_orientations": [0, 180], "shape": {"type": "simple_polygon", "data": [[0, 0], [23.0, 0], [23.0, 11.0], [0, 11.0]]}}],
        "segments": [[0, 150], [155, 305], [310, 460], [465, 615]]})
}
fn sheets(sol: &Value, input: &Value) -> usize {
    let w = sol["strip_width"].as_f64().unwrap();
    input["segments"].as_array().unwrap().iter().filter(|s| s[0].as_f64().unwrap() < w).count()
}

#[test]
fn plain_sheets() {
    let input = job(12, 45.0, 38.0); // 12 x 1710 + 759: at least 2 sheets of 15000
    let r = runs(input.clone(), 6.0, 1, 1.0);
    r.iter().for_each(|s| check(&input, s, 15, 1.0));
    assert_eq!(sheets(r.last().unwrap(), &input), 2);
}
#[test]
fn zones_stay_free() {
    let mut input = job(12, 45.0, 38.0);
    input["zones"] = json!([[[0, 0], [20, 0], [20, 20], [0, 20]], [[220, 40], [240, 40], [240, 60], [220, 60]], [[285, 80], [305, 80], [305, 100], [285, 100]]]);
    let r = runs(input.clone(), 6.0, 2, 1.0);
    r.iter().for_each(|s| check(&input, s, 15, 1.0));
    assert!(sheets(r.last().unwrap(), &input) <= 3);
}
#[test]
fn start_and_drop() {
    let mut input = job(12, 45.0, 38.0);
    // a wasteful start: four big parts per sheet, the small ones on the fourth sheet
    let mut placed = vec![];
    for i in 0..12 { placed.push(json!({"id": 0, "rotation": 0, "x": 155 * (i / 4) + 3 + 50 * (i % 2), "y": 3 + 45 * ((i % 4) / 2)})); }
    for i in 0..3 { placed.push(json!({"id": 1, "rotation": 0, "x": 470 + 30 * i, "y": 5})); }
    input["start"] = json!({"strip_width": 600, "placed": placed});
    let first = runs(input.clone(), 2.0, 3, 1.0);
    check(&input, &first[0], 15, 1.0);
    assert_eq!(first[0]["strip_width"].as_f64().unwrap(), 600.0);
    input["drop"] = json!(true);
    let r = runs(input.clone(), 8.0, 3, 1.0);
    r.iter().for_each(|s| check(&input, s, 15, 1.0));
    assert_eq!(sheets(r.last().unwrap(), &input), 2);
}
#[test]
fn plain_strip_still_works() {
    let mut input = job(12, 45.0, 38.0);
    input["segments"].take();
    let r = runs(input.clone(), 3.0, 4, 1.0);
    input["segments"] = json!([[0, 10000]]);
    r.iter().for_each(|s| check(&input, s, 15, 1.0));
}
