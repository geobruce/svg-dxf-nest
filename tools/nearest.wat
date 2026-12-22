(module
  (memory (export "memory") 64)
  ;; First 16 bytes hold the closest point. Edges and their boxes use f64.
  (func (export "nearest") (param $e i32) (param $b i32) (param $x f64) (param $y f64) (param $m f64) (result f64)
    (local $end i32) (local $a f64) (local $c f64) (local $u f64) (local $v f64)
    (local $d f64) (local $l f64) (local $t f64)
    (local.set $end (local.get $b))
    (loop $edges
      (local.set $u (f64.sub (f64.load (local.get $b)) (local.get $x)))
      (if (f64.lt (local.get $u) (f64.const 0)) (then
        (local.set $u (f64.sub (local.get $x) (f64.load offset=16 (local.get $b))))
        (if (f64.lt (local.get $u) (f64.const 0)) (then (local.set $u (f64.const 0))))))
      (local.set $v (f64.sub (f64.load offset=8 (local.get $b)) (local.get $y)))
      (if (f64.lt (local.get $v) (f64.const 0)) (then
        (local.set $v (f64.sub (local.get $y) (f64.load offset=24 (local.get $b))))
        (if (f64.lt (local.get $v) (f64.const 0)) (then (local.set $v (f64.const 0))))))
      (if (f64.lt (f64.add (f64.mul (local.get $u) (local.get $u)) (f64.mul (local.get $v) (local.get $v))) (local.get $m))
        (then
          (local.set $a (f64.load (local.get $e)))
          (local.set $c (f64.load offset=8 (local.get $e)))
          (local.set $u (f64.sub (f64.load offset=16 (local.get $e)) (local.get $a)))
          (local.set $v (f64.sub (f64.load offset=24 (local.get $e)) (local.get $c)))
          (local.set $l (f64.add (f64.mul (local.get $u) (local.get $u)) (f64.mul (local.get $v) (local.get $v))))
          (local.set $t (f64.const 0))
          (if (f64.gt (local.get $l) (f64.const 0)) (then
            (local.set $t (f64.min (f64.const 1) (f64.max (f64.const 0)
              (f64.div (f64.add
                (f64.mul (f64.sub (local.get $x) (local.get $a)) (local.get $u))
                (f64.mul (f64.sub (local.get $y) (local.get $c)) (local.get $v))) (local.get $l)))))))
          (local.set $a (f64.add (local.get $a) (f64.mul (local.get $t) (local.get $u))))
          (local.set $c (f64.add (local.get $c) (f64.mul (local.get $t) (local.get $v))))
          (local.set $u (f64.sub (local.get $x) (local.get $a)))
          (local.set $v (f64.sub (local.get $y) (local.get $c)))
          (local.set $d (f64.add (f64.mul (local.get $u) (local.get $u)) (f64.mul (local.get $v) (local.get $v))))
          (if (f64.lt (local.get $d) (local.get $m)) (then
            (local.set $m (local.get $d))
            (f64.store (i32.const 0) (local.get $a))
            (f64.store (i32.const 8) (local.get $c))))))
      (local.set $e (i32.add (local.get $e) (i32.const 32)))
      (local.set $b (i32.add (local.get $b) (i32.const 32)))
      (br_if $edges (i32.lt_u (local.get $e) (local.get $end))))
    (local.get $m)))
