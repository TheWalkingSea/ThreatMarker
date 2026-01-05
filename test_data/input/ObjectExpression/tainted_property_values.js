var taintedVal = document;
var untaintedVal = 42;

var obj = {
    a: taintedVal,
    b: untaintedVal,
    c: document.body
};

obj.a;
obj.b;
obj.c;
