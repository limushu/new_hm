;; Read UTF-8 from 0, copy matching complete passages to 65536.
;; This is a literal filter, not a parser for currency or a legal inference.
(module
 (memory (export "memory") 2 2)
 (func (export "transform") (param $len i32) (result i32)
   (local $start i32) (local $p i32) (local $out i32)
   (local $word i32) (local $cut i32) (local $hit i32) (local $amount i32)
   (loop $next
     (local.set $word (i32.and (i32.load (local.get $p)) (i32.const 0xffffff)))
     ;; 元, ￥, ¥
     (if (i32.or
           (i32.or (i32.eq (local.get $word) (i32.const 0x8385e5))
                   (i32.eq (local.get $word) (i32.const 0xa5bfef)))
           (i32.eq (i32.and (local.get $word) (i32.const 65535)) (i32.const 0xa5c2)))
         (then (local.set $hit (i32.const 1))))
     ;; A digit followed by 万 or 亿 (also catches omitted currency units).
     (if (i32.and (i32.ne (local.get $p) (i32.const 0))
          (i32.or (i32.eq (local.get $word) (i32.const 0x87b8e4))
                  (i32.eq (local.get $word) (i32.const 0xbfbae4))))
       (then
        (if (i32.lt_u (i32.sub (i32.load8_u (i32.sub (local.get $p) (i32.const 1))) (i32.const 48)) (i32.const 10))
          (then (local.set $hit (i32.const 1))))))
     ;; 。；？！ or ASCII CR, LF, or end of input
     (local.set $cut (i32.or
          (i32.or (i32.eq (local.get $word) (i32.const 0x8280e3))
                  (i32.eq (local.get $word) (i32.const 0x9bbcef)))
          (i32.or (i32.eq (local.get $word) (i32.const 0x9fbcef))
                  (i32.eq (local.get $word) (i32.const 0x81bcef)))))
     (if (i32.or (local.get $cut)
          (i32.or (i32.eq (local.get $p) (local.get $len))
            (i32.or (i32.eq (i32.load8_u (local.get $p)) (i32.const 10))
                    (i32.eq (i32.load8_u (local.get $p)) (i32.const 13)))))
       (then
         (if (local.get $cut) (then (local.set $p (i32.add (local.get $p) (i32.const 3)))))
         (if (local.get $hit)
           (then
             (local.set $amount (i32.sub (local.get $p) (local.get $start)))
             (if (local.get $out)
               (then
                 (i32.store8 offset=65536 (local.get $out) (i32.const 10))
                 (local.set $out (i32.add (local.get $out) (i32.const 1)))))
             (memory.copy (i32.add (local.get $out) (i32.const 65536))
                          (local.get $start) (local.get $amount))
             (local.set $out (i32.add (local.get $out) (local.get $amount)))
             (local.set $hit (i32.const 0))))
         (if (i32.eqz (local.get $cut)) (then (local.set $p (i32.add (local.get $p) (i32.const 1)))))
         (local.set $start (local.get $p)))
       (else (local.set $p (i32.add (local.get $p) (i32.const 1)))))
     (br_if $next (i32.le_u (local.get $p) (local.get $len))))
   (local.get $out)))
