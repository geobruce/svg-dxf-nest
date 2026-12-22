(module
  ;; Input: edge vectors as pairs of doubles. Append matching indices after
  ;; the vectors in ascending order, preserving JS convolution tie breaks.
  (memory (export "memory") 2)
  (func (export "sweep") (param $n i32) (param $a f64) (param $b f64)
      (param $c f64) (param $d f64) (param $start i32) (result i32)
    (local $i i32) (local $p i32) (local $q i32)
    (local $x f64) (local $y f64) (local $u f64) (local $w f64)
    (local.set $q (i32.mul (local.get $n) (i32.const 16)))
    (loop $edges
      (local.set $x (f64.load (local.get $p)))
      (local.set $y (f64.load offset=8 (local.get $p)))
      (local.set $u (f64.sub (f64.mul (local.get $a) (local.get $y)) (f64.mul (local.get $b) (local.get $x))))
      (local.set $w (f64.sub (f64.mul (local.get $x) (local.get $d)) (f64.mul (local.get $y) (local.get $c))))
      (block $skip
        (block $hit
          (br_if $hit (i32.and (f64.gt (local.get $u) (f64.const 0)) (f64.gt (local.get $w) (f64.const 0))))
          (if (f64.eq (local.get $u) (f64.const 0)) (then
            (if (f64.gt (f64.add (f64.mul (local.get $a) (local.get $x)) (f64.mul (local.get $b) (local.get $y))) (f64.const 0))
              (then (br_if $hit (local.get $start)) (br $skip)))))
          (br_if $skip (local.get $start))
          (br_if $skip (f64.ne (local.get $w) (f64.const 0)))
          (br_if $skip (f64.le (f64.add (f64.mul (local.get $c) (local.get $x)) (f64.mul (local.get $d) (local.get $y))) (f64.const 0))))
        (i32.store (local.get $q) (local.get $i))
        (local.set $q (i32.add (local.get $q) (i32.const 4))))
      (local.set $p (i32.add (local.get $p) (i32.const 16)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $edges (i32.lt_u (local.get $i) (local.get $n))))
    (i32.shr_u (i32.sub (local.get $q) (local.get $p)) (i32.const 2))))
