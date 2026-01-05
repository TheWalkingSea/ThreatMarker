var taintedVal = document;
var untaintedVal = 42;

var obj = {
  a: taintedVal,
  b: 42,
  c: document.body
};

obj.a;
42;
obj.c;
