var name = "John";
var age = 25;
var tainted = document.value;

var obj1 = {
  name: "John",
  age: 25
};
var obj2 = {
  tainted: tainted,
  clean: 42
};

"John";
25;
obj2.tainted;
42;
