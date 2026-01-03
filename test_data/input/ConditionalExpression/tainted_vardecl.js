var a = 0;
var b;
var c;

var result = tainted ? (b = 5, a++) : (c = 10, a--);

a;
b;
c;
result;
