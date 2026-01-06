var taintedVal = document;
var untaintedVal = 42;

var obj = {
  a: taintedVal,
  b: 42,
  c: document.body
};

taintedVal;
42;
document.body;
