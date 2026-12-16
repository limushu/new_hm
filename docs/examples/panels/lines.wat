;; Drop empty ASCII whitespace-only lines. Keep the order and each
;; surviving line's bytes, using a single LF between items.
(module
 (memory (export "memory") 2 2)
 (func (export "transform") (param $len i32) (result i32)
   (local $start i32) (local $p i32) (local $out i32)
   (local $c i32) (local $visible i32) (local $size i32)
   (loop $next
     (local.set $c (i32.load8_u (local.get $p)))
     (if (i32.or (i32.eq (local.get $p) (local.get $len))
           (i32.or (i32.eq (local.get $c) (i32.const 10))
                   (i32.eq (local.get $c) (i32.const 13))))
       (then
         (if (local.get $visible)
           (then
             (if (local.get $out)
               (then
                 (i32.store8 offset=65536 (local.get $out) (i32.const 10))
                 (local.set $out (i32.add (local.get $out) (i32.const 1)))))
             (local.set $size (i32.sub (local.get $p) (local.get $start)))
             (memory.copy (i32.add (local.get $out) (i32.const 65536))
                          (local.get $start) (local.get $size))
             (local.set $out (i32.add (local.get $out) (local.get $size)))))
         (local.set $start (i32.add (local.get $p) (i32.const 1)))
         (local.set $visible (i32.const 0)))
       (else
         (if (i32.and (i32.ne (local.get $c) (i32.const 32))
                      (i32.ne (local.get $c) (i32.const 9)))
           (then (local.set $visible (i32.const 1))))))
     (local.set $p (i32.add (local.get $p) (i32.const 1)))
     (br_if $next (i32.le_u (local.get $p) (local.get $len))))
   (local.get $out)))
