var counter = 0;

var obj = {
  increment() {
    counter++;
    return counter;
  },

  add(n) {
    counter = counter + n;
    return counter;
  }

};
var result1 = (obj.increment(), 1);
var result2 = (obj.add(5), 6);

1;
6;
6;